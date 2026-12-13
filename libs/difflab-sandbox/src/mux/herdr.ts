import { spawn } from 'node:child_process'
import { basename } from 'node:path'
import type { MuxBackend } from 'difflab-db'
import { createLibLogger } from 'utils/logx'
import { buildMuxAttachCommand, normalizeMuxWindow } from '../workstation.js'
import {
  defaultMuxCommandRunner,
  normalizeMuxSession,
  shellQuote,
  type MuxAdapter,
  type MuxAdapterOptions,
  type MuxCommandRunner,
  type MuxLaunchWindowInput,
  type MuxLaunchWindowResult,
  type MuxWindowInfo,
} from './adapter.js'

// Constants -------------------------------------------------------------------
const logger = createLibLogger('sandbox')

// Types -----------------------------------------------------------------------
type HerdrWorkspaceRecord = {
  id?: string
  workspace_id?: string
  name?: string
  label?: string
  cwd?: string
  path?: string
  root?: string
  active?: boolean
}

// API -------------------------------------------------------------------------
/** `herdr` (`herdrcore`) multiplexer adapter supporting parent project workspaces and nested Git worktrees in `difflab-flows`. */
export class HerdrMuxAdapter implements MuxAdapter {
  readonly backend: MuxBackend = 'herdr'
  private readonly runCommand: MuxCommandRunner
  private readonly fallbackToShell: boolean

  constructor(options: MuxAdapterOptions = {}) {
    this.runCommand = options.runCommand ?? defaultMuxCommandRunner
    this.fallbackToShell = options.fallbackToShell ?? true
  }

  /** Ensure the dedicated `herdr` session exists and is started. */
  async ensureSession(session: string, cwd: string): Promise<void> {
    const safe = normalizeMuxSession(session)
    try {
      await this.runCommand('herdr', ['session', 'start', '--name', safe, '--cwd', cwd])
    } catch {
      // Session may already be running or managed by an existing herdrcore daemon.
    }
  }

  /** Run a command inside an existing pane in `session`, falling back to a shell when `herdr` is absent. */
  async launchCommand(session: string, command: string, cwd: string): Promise<void> {
    const safe = normalizeMuxSession(session)
    await this.ensureSession(safe, cwd)
    try {
      const { stdout } = await this.runCommand('herdr', ['--session', safe, 'pane', 'list'])
      const paneId = extractFirstPaneId(stdout)
      if (paneId) {
        await this.runCommand('herdr', ['--session', safe, 'pane', 'run', paneId, command])
        return
      }
    } catch {
      // Fall back to detached shell execution if local herdr daemon is unavailable.
    }
    if (this.fallbackToShell) {
      await spawnDetachedShell(command, cwd)
    }
  }

  /**
   * Launch a flow inside a dedicated workspace or nested Git worktree under `difflab-flows`.
   * When `repoRoot` is provided, ensures the parent project workspace exists first and nests the worktree under it.
   */
  async launchWindow(input: MuxLaunchWindowInput): Promise<MuxLaunchWindowResult> {
    const safeSession = normalizeMuxSession(input.session)
    const label = normalizeMuxWindow(input.windowName)
    const repoRoot = input.repoRoot?.trim() || undefined
    const repoName = input.repoName?.trim() || (repoRoot ? basename(repoRoot) : undefined)
    const fullCommand = prependEnvToCommand(input.command, input.env)

    try {
      await this.ensureSession(safeSession, repoRoot ?? input.cwd)

      let targetId = ''
      let worktreeCwd = input.worktreePath ?? input.cwd
      let paneId: string | null = null

      if (repoRoot) {
        const parentId = await this.ensureParentProjectWorkspace(
          safeSession,
          repoRoot,
          repoName ?? 'project',
        )
        if (input.branchName) {
          const wtArgs = [
            '--session',
            safeSession,
            'worktree',
            'create',
            '--workspace',
            parentId,
            '--branch',
            input.branchName,
            ...(input.baseRef ? ['--base', input.baseRef] : []),
            '--label',
            label,
            '--no-focus',
          ]
          const { stdout } = await this.runCommand('herdr', wtArgs)
          const parsed = parseHerdrCreateResult(stdout)
          targetId = parsed.workspaceId || label
          worktreeCwd = parsed.cwd || worktreeCwd
          paneId = parsed.paneId
        } else {
          const { stdout } = await this.runCommand('herdr', [
            '--session',
            safeSession,
            'workspace',
            'create',
            '--name',
            label,
            '--cwd',
            input.cwd,
            '--no-focus',
          ])
          const parsed = parseHerdrCreateResult(stdout)
          targetId = parsed.workspaceId || label
          worktreeCwd = parsed.cwd || input.cwd
          paneId = parsed.paneId
        }
      } else {
        const { stdout } = await this.runCommand('herdr', [
          '--session',
          safeSession,
          'workspace',
          'create',
          '--name',
          label,
          '--cwd',
          input.cwd,
          '--no-focus',
        ])
        const parsed = parseHerdrCreateResult(stdout)
        targetId = parsed.workspaceId || label
        worktreeCwd = parsed.cwd || input.cwd
        paneId = parsed.paneId
      }

      if (!paneId) {
        const { stdout } = await this.runCommand('herdr', [
          '--session',
          safeSession,
          'pane',
          'list',
          '--workspace',
          targetId,
        ])
        paneId = extractFirstPaneId(stdout)
      }

      if (paneId) {
        await this.runCommand('herdr', [
          '--session',
          safeSession,
          'pane',
          'run',
          paneId,
          fullCommand,
        ])
      } else if (this.fallbackToShell) {
        await spawnDetachedShell(fullCommand, worktreeCwd, input.env)
      }

      return {
        backend: this.backend,
        session: safeSession,
        windowName: label,
        targetId,
        worktreeCwd,
        attachCommand: this.attachCommand(safeSession),
      }
    } catch (error) {
      if (!this.fallbackToShell) throw error
      logger.warn('Herdr launchWindow unavailable; falling back to detached host shell', {
        session: safeSession,
        windowName: label,
        error: error instanceof Error ? error.message : String(error),
      })
      await spawnDetachedShell(fullCommand, input.worktreePath ?? input.cwd, input.env)
      return {
        backend: this.backend,
        session: safeSession,
        windowName: label,
        targetId: `shell:${label}`,
        worktreeCwd: input.worktreePath ?? input.cwd,
        attachCommand: this.attachCommand(safeSession),
      }
    }
  }

  /** List active workspaces inside the Herdr `session`. */
  async listWindows(session: string): Promise<MuxWindowInfo[]> {
    const safeSession = normalizeMuxSession(session)
    try {
      const { stdout } = await this.runCommand('herdr', [
        '--session',
        safeSession,
        'workspace',
        'list',
      ])
      return parseHerdrWorkspaces(stdout).map((ws) => ({
        id: ws.id ?? ws.workspace_id ?? '',
        name: ws.name ?? ws.label ?? '',
        active: Boolean(ws.active),
      }))
    } catch {
      return []
    }
  }

  /** Rename a Herdr workspace tab (`ok:<label>` or `fail:<label>`). */
  async renameWindow(session: string, targetId: string, newName: string): Promise<void> {
    if (targetId.startsWith('shell:')) return
    const safeSession = normalizeMuxSession(session)
    await this.runCommand('herdr', [
      '--session',
      safeSession,
      'workspace',
      'rename',
      targetId,
      normalizeMuxWindow(newName),
    ])
  }

  /** Close a finished Herdr workspace tab without deleting its Git worktree. */
  async closeWindow(session: string, targetId: string): Promise<void> {
    if (targetId.startsWith('shell:')) return
    const safeSession = normalizeMuxSession(session)
    await this.runCommand('herdr', ['--session', safeSession, 'workspace', 'close', targetId])
  }

  /** Remove a Herdr-managed Git worktree when `--worktrees` cleanup is explicitly requested. */
  async removeWorktree(session: string, targetId: string): Promise<void> {
    if (targetId.startsWith('shell:')) return
    const safeSession = normalizeMuxSession(session)
    await this.runCommand('herdr', ['--session', safeSession, 'worktree', 'remove', targetId])
  }

  /** Build the interactive attach command (`herdr session attach <session>`). */
  attachCommand(session: string, windowTarget?: string): string {
    return buildMuxAttachCommand('herdr', session, windowTarget)
  }

  /** Build a remote shell bootstrap snippet that starts `herdr` and runs `command`. */
  remoteLaunchShellCommand(session: string, command: string, cwd: string): string {
    const safe = normalizeMuxSession(session)
    const scriptPath = `/tmp/difflab-${safe}.sh`
    const encoded = Buffer.from(command, 'utf8').toString('base64')
    const cwdExpr = cwd === '$HOME' ? '"$HOME"' : shellQuote(cwd)
    return `printf '%s' ${shellQuote(encoded)} | base64 -d > ${scriptPath} && chmod 700 ${scriptPath} && cd ${cwdExpr} && (command -v herdr >/dev/null 2>&1 && herdr session start --name ${safe} --cwd ${cwdExpr} >/dev/null 2>&1 || true) && nohup bash -l ${scriptPath} >/tmp/${safe}.log 2>&1 &`
  }

  private async ensureParentProjectWorkspace(
    safeSession: string,
    repoRoot: string,
    repoName: string,
  ): Promise<string> {
    try {
      const { stdout } = await this.runCommand('herdr', [
        '--session',
        safeSession,
        'workspace',
        'list',
      ])
      const existing = parseHerdrWorkspaces(stdout).find(
        (ws) =>
          ws.cwd === repoRoot ||
          ws.path === repoRoot ||
          ws.root === repoRoot ||
          ws.name === repoName,
      )
      const existingId = existing?.id ?? existing?.workspace_id
      if (existingId) return existingId
    } catch {
      // Workspace list may fail on a brand new session; proceed to create.
    }

    const { stdout } = await this.runCommand('herdr', [
      '--session',
      safeSession,
      'workspace',
      'create',
      '--name',
      repoName,
      '--cwd',
      repoRoot,
      '--no-focus',
    ])
    const created = parseHerdrCreateResult(stdout)
    return created.workspaceId || repoName
  }
}

// Helpers ---------------------------------------------------------------------
function parseHerdrWorkspaces(stdout: string): HerdrWorkspaceRecord[] {
  try {
    const parsed = JSON.parse(stdout) as {
      result?: { workspaces?: HerdrWorkspaceRecord[] }
      workspaces?: HerdrWorkspaceRecord[]
    }
    return parsed.result?.workspaces ?? parsed.workspaces ?? []
  } catch {
    return []
  }
}

function parseHerdrCreateResult(stdout: string): {
  workspaceId: string
  paneId: string | null
  cwd: string | null
} {
  try {
    const parsed = JSON.parse(stdout) as {
      result?: {
        id?: string
        workspace_id?: string
        pane_id?: string
        cwd?: string
        path?: string
        workspace?: { id?: string; cwd?: string; path?: string }
      }
      id?: string
      workspace_id?: string
      pane_id?: string
      cwd?: string
      path?: string
    }
    const r = parsed.result ?? parsed
    const ws = 'workspace' in r ? r.workspace : undefined
    return {
      workspaceId: r.workspace_id ?? r.id ?? ws?.id ?? '',
      paneId: r.pane_id ?? null,
      cwd: r.cwd ?? r.path ?? ws?.cwd ?? ws?.path ?? null,
    }
  } catch {
    return { workspaceId: '', paneId: null, cwd: null }
  }
}

function extractFirstPaneId(stdout: string): string | null {
  try {
    const parsed = JSON.parse(stdout) as {
      result?: { panes?: Array<{ pane_id?: string; id?: string }> }
      panes?: Array<{ pane_id?: string; id?: string }>
    }
    const panes = parsed.result?.panes ?? parsed.panes ?? []
    return panes[0]?.pane_id ?? panes[0]?.id ?? null
  } catch {
    return null
  }
}

function prependEnvToCommand(command: string, env?: Record<string, string>): string {
  if (!env || Object.keys(env).length === 0) return command
  const exports = Object.entries(env)
    .map(([key, value]) => `export ${key}=${shellQuote(value)}`)
    .join('; ')
  return `${exports}; ${command}`
}

async function spawnDetachedShell(
  command: string,
  cwd: string,
  env?: Record<string, string>,
): Promise<void> {
  const child = spawn('bash', ['-lc', command], {
    cwd,
    env: env ? { ...process.env, ...env } : process.env,
    detached: true,
    stdio: 'ignore',
  })
  child.unref()
}
