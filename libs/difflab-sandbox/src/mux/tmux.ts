import { spawn } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import {
  findExistingGitWorktreeForBranch,
  resolveGitBranchState,
  stripHeadsPrefix,
} from 'utils/gitx'
import { createLibLogger } from 'utils/logx'
import {
  defineMuxAdapter,
  normalizeMuxSession,
  shellQuote,
  type MuxLaunchWindowInput,
  type MuxLaunchWindowResult,
  type MuxWindowInfo,
} from '../core/mux.js'
import { buildMuxAttachCommand, normalizeMuxWindow } from '../workstation.js'

// Constants -------------------------------------------------------------------
const logger = createLibLogger(['difflab', 'sandbox'])

// API -------------------------------------------------------------------------
/** `tmux` multiplexer adapter factory with Git worktree isolation and `<repo>/<label>` windows inside `difflab-flows`. */
export const tmuxMuxAdapter = defineMuxAdapter({
  backend: 'tmux',
  create({ runCommand, worktreesDir: configuredWorktreesDir, fallbackToShell }) {
    const worktreesDir = configuredWorktreesDir ?? join(homedir(), '.difflab', 'worktrees')
    const attachCommand = (session: string, windowTarget?: string): string =>
      buildMuxAttachCommand('tmux', session, windowTarget)

    const ensureSession = async (session: string, cwd: string): Promise<void> => {
      const safe = normalizeMuxSession(session)
      try {
        await runCommand('tmux', ['has-session', '-t', safe])
      } catch {
        await runCommand('tmux', ['new-session', '-d', '-s', safe, '-c', cwd])
      }
    }

    return {
      ensureSession,

      async launchCommand(session: string, command: string, cwd: string): Promise<void> {
        const safe = normalizeMuxSession(session)
        await ensureSession(safe, cwd)
        await runCommand('tmux', ['send-keys', '-t', safe, command, 'C-m'])
      },

      async launchWindow(input: MuxLaunchWindowInput): Promise<MuxLaunchWindowResult> {
        const safeSession = normalizeMuxSession(input.session)
        const repoRoot = input.repoRoot?.trim() || undefined
        const repoName = input.repoName?.trim() || (repoRoot ? basename(repoRoot) : undefined)
        const baseLabel = normalizeMuxWindow(input.windowName)
        const windowName = repoName ? normalizeMuxWindow(`${repoName}/${baseLabel}`) : baseLabel
        const fullCommand = prependEnvToCommand(input.command, input.env)

        let worktreeCwd = input.worktreePath ?? input.cwd
        if (repoRoot && input.branchName) {
          const cleanBranch = stripHeadsPrefix(input.branchName)
          const existingPath = await findExistingGitWorktreeForBranch(
            repoRoot,
            cleanBranch,
            runCommand,
          )
          if (existingPath) {
            worktreeCwd = existingPath
            logger.debug(
              'Reusing existing branch worktree in mux session: backend={backend} session={session} branch={branchName} cwd={worktreeCwd}',
              {
                backend: 'tmux',
                session: safeSession,
                branchName: cleanBranch,
                worktreeCwd,
              },
            )
          } else {
            const safeFolder = baseLabel.replaceAll(/[^a-zA-Z0-9._-]+/g, '-')
            worktreeCwd = input.worktreePath ?? join(worktreesDir, repoName ?? 'repo', safeFolder)
            await mkdir(join(worktreesDir, repoName ?? 'repo'), { recursive: true })
            const branchState = await resolveGitBranchState(repoRoot, cleanBranch, runCommand)
            const gitArgs = buildTmuxWorktreeAddArgs(
              repoRoot,
              worktreeCwd,
              cleanBranch,
              branchState,
              input.baseRef,
            )
            try {
              await runCommand('git', gitArgs)
              logger.debug(
                'Created branch worktree in mux session: backend={backend} session={session} branch={branchName} state={branchState} cwd={worktreeCwd}',
                {
                  backend: 'tmux',
                  session: safeSession,
                  branchName: cleanBranch,
                  branchState,
                  worktreeCwd,
                },
              )
            } catch (error) {
              logger.debug('git worktree add returned non-zero (may already exist)', {
                repoRoot,
                worktreeCwd,
                error: error instanceof Error ? error.message : String(error),
              })
            }
          }
        }

        try {
          await ensureSession(safeSession, repoRoot ?? worktreeCwd)
          const { stdout } = await runCommand('tmux', [
            'new-window',
            '-d',
            '-P',
            '-F',
            '#{window_id}',
            '-t',
            safeSession,
            '-n',
            windowName,
            '-c',
            worktreeCwd,
            `bash -lc ${shellQuote(`cd ${shellQuote(worktreeCwd)} && ${fullCommand}`)}`,
          ])
          const targetId = stdout.trim() || windowName
          await runCommand('tmux', ['set-option', '-t', targetId, 'remain-on-exit', 'on'])

          return {
            backend: 'tmux',
            session: safeSession,
            windowName,
            targetId,
            worktreeCwd,
            attachCommand: attachCommand(safeSession),
          }
        } catch (error) {
          if (!fallbackToShell) throw error
          logger.warn('Tmux launchWindow unavailable; falling back to detached host shell', {
            session: safeSession,
            windowName,
            error: error instanceof Error ? error.message : String(error),
          })
          await spawnDetachedShell(fullCommand, worktreeCwd, input.env)
          return {
            backend: 'tmux',
            session: safeSession,
            windowName,
            targetId: `shell:${windowName}`,
            worktreeCwd,
            attachCommand: attachCommand(safeSession),
          }
        }
      },

      async listWindows(session: string): Promise<MuxWindowInfo[]> {
        const safeSession = normalizeMuxSession(session)
        try {
          const { stdout } = await runCommand('tmux', [
            'list-windows',
            '-t',
            safeSession,
            '-F',
            '#{window_id}\t#{window_name}\t#{window_active}',
          ])
          return stdout
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean)
            .map((line) => {
              const [id = '', name = '', active = '0'] = line.split('\t')
              return { id, name, active: active === '1' }
            })
        } catch {
          return []
        }
      },

      async renameWindow(_session: string, targetId: string, newName: string): Promise<void> {
        if (targetId.startsWith('shell:')) return
        await runCommand('tmux', ['rename-window', '-t', targetId, normalizeMuxWindow(newName)])
      },

      async closeWindow(_session: string, targetId: string): Promise<void> {
        if (targetId.startsWith('shell:')) return
        await runCommand('tmux', ['kill-window', '-t', targetId])
      },

      async removeWorktree(
        _session: string,
        targetId: string,
        worktreePath?: string,
      ): Promise<void> {
        if (!targetId.startsWith('shell:')) {
          await runCommand('tmux', ['kill-window', '-t', targetId]).catch(() => {})
        }
        if (worktreePath) {
          await runCommand('git', ['worktree', 'remove', '--force', worktreePath])
        }
      },

      attachCommand,

      remoteLaunchShellCommand(session: string, command: string, cwd: string): string {
        const safe = normalizeMuxSession(session)
        const scriptPath = `/tmp/difflab-${safe}.sh`
        const encoded = Buffer.from(command, 'utf8').toString('base64')
        const cwdExpr = cwd === '$HOME' ? '"$HOME"' : shellQuote(cwd)
        return `printf '%s' ${shellQuote(encoded)} | base64 -d > ${scriptPath} && chmod 700 ${scriptPath} && (tmux has-session -t ${safe} 2>/dev/null || tmux new-session -d -s ${safe} -c ${cwdExpr}) && tmux send-keys -t ${safe} "bash -l ${scriptPath}" C-m`
      },
    }
  },
})

// Helpers ---------------------------------------------------------------------
function buildTmuxWorktreeAddArgs(
  repoRoot: string,
  worktreeCwd: string,
  branchName: string,
  branchState: 'local' | 'remote' | 'new',
  baseRef?: string,
): string[] {
  if (branchState === 'local') {
    return ['-C', repoRoot, 'worktree', 'add', worktreeCwd, branchName]
  }
  if (branchState === 'remote') {
    return [
      '-C',
      repoRoot,
      'worktree',
      'add',
      '-b',
      branchName,
      worktreeCwd,
      baseRef ?? `origin/${branchName}`,
    ]
  }
  const args = ['-C', repoRoot, 'worktree', 'add', '-B', branchName, worktreeCwd]
  if (baseRef) args.push(baseRef)
  return args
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
