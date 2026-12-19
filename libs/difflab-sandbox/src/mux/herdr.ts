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
import {
  findExistingGitWorktreeForBranch,
  resolveGitBranchState,
  stripHeadsPrefix,
} from './git-worktree.js'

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
  focused?: boolean
  worktree?: {
    checkout_path?: string
    repo_root?: string
    repo_name?: string
    is_linked_worktree?: boolean
  }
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

  /** Ensure the dedicated `herdr` named session server is running and accepting socket commands. */
  async ensureSession(session: string, cwd: string): Promise<void> {
    const safe = normalizeMuxSession(session)
    try {
      await this.runCommand('herdr', ['--session', safe, 'workspace', 'list'])
      return
    } catch {
      // Named session server is not running yet; launch it headless below.
    }

    if (this.runCommand !== defaultMuxCommandRunner) {
      try {
        await this.runCommand('herdr', ['--session', safe, 'server'])
      } catch {
        // Injected mock may not handle server startup.
      }
      return
    }

    let spawnFailed = false
    const child = spawn('herdr', ['--session', safe, 'server'], {
      cwd,
      detached: true,
      stdio: 'ignore',
    })
    child.on('error', () => {
      spawnFailed = true
    })
    child.unref()

    const deadline = Date.now() + 4_000
    while (Date.now() < deadline && !spawnFailed) {
      await sleep(150)
      if (spawnFailed) break
      try {
        await this.runCommand('herdr', ['--session', safe, 'workspace', 'list'])
        return
      } catch {
        // Wait for session socket readiness.
      }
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
          const launched = await this.launchBranchWorktree({
            safeSession,
            parentId,
            repoRoot,
            label,
            branchName: stripHeadsPrefix(input.branchName),
            baseRef: input.baseRef,
            fallbackCwd: input.cwd,
            defaultWorktreeCwd: worktreeCwd,
          })
          targetId = launched.targetId
          worktreeCwd = launched.worktreeCwd
          paneId = launched.paneId
        } else {
          const launched = await this.createPlainWorkspace(safeSession, label, input.cwd)
          targetId = launched.targetId
          worktreeCwd = launched.worktreeCwd
          paneId = launched.paneId
        }
      } else {
        const launched = await this.createPlainWorkspace(safeSession, label, input.cwd)
        targetId = launched.targetId
        worktreeCwd = launched.worktreeCwd
        paneId = launched.paneId
      }

      if (!paneId) {
        const workspaceTarget = targetId.includes(':')
          ? targetId.split(':')[0] || targetId
          : targetId
        const { stdout } = await this.runCommand('herdr', [
          '--session',
          safeSession,
          'pane',
          'list',
          '--workspace',
          workspaceTarget,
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

  /** Rename a Herdr workspace or tab (`ok:<label>` or `fail:<label>`). */
  async renameWindow(session: string, targetId: string, newName: string): Promise<void> {
    if (targetId.startsWith('shell:')) return
    const safeSession = normalizeMuxSession(session)
    const resource = targetId.includes(':') ? 'tab' : 'workspace'
    await this.runCommand('herdr', [
      '--session',
      safeSession,
      resource,
      'rename',
      targetId,
      normalizeMuxWindow(newName),
    ])
  }

  /** Close a finished Herdr workspace or tab without deleting its Git worktree. */
  async closeWindow(session: string, targetId: string): Promise<void> {
    if (targetId.startsWith('shell:')) return
    const safeSession = normalizeMuxSession(session)
    const resource = targetId.includes(':') ? 'tab' : 'workspace'
    await this.runCommand('herdr', ['--session', safeSession, resource, 'close', targetId])
  }

  /** Remove a Herdr-managed Git worktree when `--worktrees` cleanup is explicitly requested. */
  async removeWorktree(session: string, targetId: string): Promise<void> {
    if (targetId.startsWith('shell:')) return
    const safeSession = normalizeMuxSession(session)
    await this.runCommand('herdr', [
      '--session',
      safeSession,
      'worktree',
      'remove',
      '--workspace',
      targetId,
      '--trust-repository',
    ])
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
    return `printf '%s' ${shellQuote(encoded)} | base64 -d > ${scriptPath} && chmod 700 ${scriptPath} && cd ${cwdExpr} && (command -v herdr >/dev/null 2>&1 && (herdr --session ${safe} workspace list >/dev/null 2>&1 || nohup herdr --session ${safe} server >/tmp/${safe}-herdr.log 2>&1 &) || true) && nohup bash -l ${scriptPath} >/tmp/${safe}.log 2>&1 &`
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
          ws.worktree?.checkout_path === repoRoot ||
          ws.worktree?.repo_root === repoRoot ||
          ws.cwd === repoRoot ||
          ws.path === repoRoot ||
          ws.root === repoRoot ||
          ws.label === repoName ||
          ws.name === repoName,
      )
      const existingId = existing?.workspace_id ?? existing?.id
      if (existingId) return existingId
    } catch {
      // Workspace list may fail on a brand new session; proceed to create.
    }

    const { stdout } = await this.runCommand('herdr', [
      '--session',
      safeSession,
      'workspace',
      'create',
      '--label',
      repoName,
      '--cwd',
      repoRoot,
      '--no-focus',
    ])
    const created = parseHerdrCreateResult(stdout)
    return created.workspaceId || repoName
  }

  private async createPlainWorkspace(
    safeSession: string,
    label: string,
    cwd: string,
  ): Promise<{ targetId: string; worktreeCwd: string; paneId: string | null }> {
    const { stdout } = await this.runCommand('herdr', [
      '--session',
      safeSession,
      'workspace',
      'create',
      '--label',
      label,
      '--cwd',
      cwd,
      '--no-focus',
    ])
    const parsed = parseHerdrCreateResult(stdout)
    return {
      targetId: parsed.workspaceId || label,
      worktreeCwd: parsed.cwd || cwd,
      paneId: parsed.paneId,
    }
  }

  private async launchBranchWorktree(params: {
    readonly safeSession: string
    readonly parentId: string
    readonly repoRoot: string
    readonly label: string
    readonly branchName: string
    readonly baseRef?: string
    readonly fallbackCwd: string
    readonly defaultWorktreeCwd: string
  }): Promise<{ targetId: string; worktreeCwd: string; paneId: string | null }> {
    const existingPath = await findExistingGitWorktreeForBranch(
      this.runCommand,
      params.repoRoot,
      params.branchName,
    )
    if (existingPath) {
      const reused = await this.openExistingBranchWorktree(
        params.safeSession,
        params.parentId,
        existingPath,
        params.label,
      )
      logger.debug(
        'Reusing existing branch worktree in mux session: backend={backend} session={session} branch={branchName} target={targetId} cwd={worktreeCwd}',
        {
          backend: this.backend,
          session: params.safeSession,
          branchName: params.branchName,
          worktreeCwd: reused.worktreeCwd,
          targetId: reused.targetId,
        },
      )
      return reused
    }

    const branchState = await resolveGitBranchState(
      this.runCommand,
      params.repoRoot,
      params.branchName,
    )
    const effectiveBaseRef =
      branchState === 'local'
        ? undefined
        : branchState === 'remote'
          ? (params.baseRef ?? `origin/${params.branchName}`)
          : params.baseRef

    const wtArgs = [
      '--session',
      params.safeSession,
      'worktree',
      'create',
      '--workspace',
      params.parentId,
      '--branch',
      params.branchName,
      ...(effectiveBaseRef ? ['--base', effectiveBaseRef] : []),
      '--label',
      params.label,
      '--no-focus',
      '--trust-repository',
    ]
    try {
      const { stdout } = await this.runCommand('herdr', wtArgs)
      const parsed = parseHerdrCreateResult(stdout)
      if (parsed.workspaceId) {
        const worktreeCwd = parsed.cwd || params.defaultWorktreeCwd
        logger.debug(
          'Created branch worktree in mux session: backend={backend} session={session} branch={branchName} state={branchState} target={targetId} cwd={worktreeCwd}',
          {
            backend: this.backend,
            session: params.safeSession,
            branchName: params.branchName,
            branchState,
            worktreeCwd,
            targetId: parsed.workspaceId,
          },
        )
        return {
          targetId: parsed.workspaceId,
          worktreeCwd,
          paneId: parsed.paneId,
        }
      }
    } catch {
      // Fall back to a plain Herdr workspace tab below if worktree creation fails.
    }
    return await this.createPlainWorkspace(params.safeSession, params.label, params.fallbackCwd)
  }

  private async openExistingBranchWorktree(
    safeSession: string,
    parentId: string,
    existingPath: string,
    label: string,
  ): Promise<{ targetId: string; worktreeCwd: string; paneId: string | null }> {
    const existingWsId = await this.findWorkspaceByPath(safeSession, existingPath)
    if (existingWsId) {
      try {
        const { stdout } = await this.runCommand('herdr', [
          '--session',
          safeSession,
          'tab',
          'create',
          '--workspace',
          existingWsId,
          '--cwd',
          existingPath,
          '--label',
          label,
          '--no-focus',
        ])
        const parsed = parseHerdrCreateResult(stdout)
        return {
          targetId: parsed.tabId || existingWsId,
          worktreeCwd: parsed.cwd || existingPath,
          paneId: parsed.paneId,
        }
      } catch {
        // Fall through to opening/creating a workspace if tab creation fails.
      }
    }

    try {
      const { stdout } = await this.runCommand('herdr', [
        '--session',
        safeSession,
        'worktree',
        'open',
        '--workspace',
        parentId,
        '--path',
        existingPath,
        '--label',
        label,
        '--no-focus',
        '--trust-repository',
      ])
      const parsed = parseHerdrCreateResult(stdout)
      if (parsed.workspaceId) {
        return {
          targetId: parsed.workspaceId,
          worktreeCwd: parsed.cwd || existingPath,
          paneId: parsed.paneId,
        }
      }
    } catch {
      // Fall back to a plain workspace rooted at the existing worktree checkout.
    }
    return await this.createPlainWorkspace(safeSession, label, existingPath)
  }

  private async findWorkspaceByPath(
    safeSession: string,
    checkoutPath: string,
  ): Promise<string | null> {
    try {
      const { stdout } = await this.runCommand('herdr', [
        '--session',
        safeSession,
        'workspace',
        'list',
      ])
      const match = parseHerdrWorkspaces(stdout).find(
        (ws) =>
          ws.worktree?.checkout_path === checkoutPath ||
          ws.cwd === checkoutPath ||
          ws.path === checkoutPath ||
          ws.root === checkoutPath,
      )
      return match?.workspace_id ?? match?.id ?? null
    } catch {
      return null
    }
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
  tabId: string | null
  paneId: string | null
  cwd: string | null
} {
  try {
    const parsed = JSON.parse(stdout) as {
      result?: {
        id?: string
        workspace_id?: string
        tab_id?: string
        pane_id?: string
        cwd?: string
        path?: string
        worktree?: { checkout_path?: string }
        tab?: { tab_id?: string; id?: string }
        pane?: { pane_id?: string; id?: string }
        workspace?: {
          id?: string
          workspace_id?: string
          cwd?: string
          path?: string
          worktree?: { checkout_path?: string }
        }
      }
      id?: string
      workspace_id?: string
      tab_id?: string
      pane_id?: string
      cwd?: string
      path?: string
    }
    const r = parsed.result ?? parsed
    const ws = 'workspace' in r ? r.workspace : undefined
    const tab = 'tab' in r ? r.tab : undefined
    const pane = 'pane' in r ? r.pane : undefined
    const wt = 'worktree' in r ? r.worktree : undefined
    return {
      workspaceId: r.workspace_id ?? ws?.workspace_id ?? r.id ?? ws?.id ?? '',
      tabId: r.tab_id ?? tab?.tab_id ?? tab?.id ?? null,
      paneId: r.pane_id ?? pane?.pane_id ?? pane?.id ?? null,
      cwd:
        wt?.checkout_path ??
        ws?.worktree?.checkout_path ??
        r.cwd ??
        r.path ??
        ws?.cwd ??
        ws?.path ??
        null,
    }
  } catch {
    return { workspaceId: '', tabId: null, paneId: null, cwd: null }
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms))
}
