import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { MuxBackend } from 'difflab-db'

// Constants -------------------------------------------------------------------
const execFileAsync = promisify(execFile)

// Types -----------------------------------------------------------------------
/** Transport-agnostic terminal multiplexer adapter for `herdr` and `tmux`. */
export interface MuxAdapter {
  readonly backend: MuxBackend
  ensureSession(session: string, cwd: string): Promise<void>
  launchCommand(session: string, command: string, cwd: string): Promise<void>
  attachCommand(session: string): string
  remoteLaunchShellCommand(session: string, command: string, cwd: string): string
}

// API -------------------------------------------------------------------------
/** Create a `MuxAdapter` for the user-selected backend (`herdr` or `tmux`). */
export function createMuxAdapter(backend: MuxBackend = 'herdr'): MuxAdapter {
  return backend === 'tmux' ? new TmuxMuxAdapter() : new HerdrMuxAdapter()
}

/** Normalize a mux session identifier to safe alphanumeric/hyphen/underscore characters. */
export function normalizeMuxSession(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replaceAll(/[^a-z0-9_-]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, 48)
  return cleaned || 'difflab'
}

/** `tmux` multiplexer adapter. */
export class TmuxMuxAdapter implements MuxAdapter {
  readonly backend: MuxBackend = 'tmux'

  async ensureSession(session: string, cwd: string): Promise<void> {
    const safe = normalizeMuxSession(session)
    try {
      await execFileAsync('tmux', ['has-session', '-t', safe])
    } catch {
      await execFileAsync('tmux', ['new-session', '-d', '-s', safe, '-c', cwd])
    }
  }

  async launchCommand(session: string, command: string, cwd: string): Promise<void> {
    const safe = normalizeMuxSession(session)
    await this.ensureSession(safe, cwd)
    await execFileAsync('tmux', ['send-keys', '-t', safe, command, 'C-m'])
  }

  attachCommand(session: string): string {
    return `tmux new-session -A -s ${normalizeMuxSession(session)}`
  }

  remoteLaunchShellCommand(session: string, command: string, cwd: string): string {
    const safe = normalizeMuxSession(session)
    const scriptPath = `/tmp/difflab-${safe}.sh`
    const encoded = Buffer.from(command, 'utf8').toString('base64')
    const cwdExpr = cwd === '$HOME' ? '"$HOME"' : shellQuote(cwd)
    return `printf '%s' ${shellQuote(encoded)} | base64 -d > ${scriptPath} && chmod 700 ${scriptPath} && (tmux has-session -t ${safe} 2>/dev/null || tmux new-session -d -s ${safe} -c ${cwdExpr}) && tmux send-keys -t ${safe} "bash ${scriptPath}" C-m`
  }
}

/** `herdr` (`herdrcore`) multiplexer adapter with safe shell launch fallback. */
export class HerdrMuxAdapter implements MuxAdapter {
  readonly backend: MuxBackend = 'herdr'

  async ensureSession(session: string, cwd: string): Promise<void> {
    const safe = normalizeMuxSession(session)
    try {
      await execFileAsync('herdr', ['session', 'start', '--name', safe, '--cwd', cwd])
    } catch {
      // Session may already be running or managed by an existing herdrcore daemon.
    }
  }

  async launchCommand(session: string, command: string, cwd: string): Promise<void> {
    const safe = normalizeMuxSession(session)
    await this.ensureSession(safe, cwd)
    try {
      const { stdout } = await execFileAsync('herdr', ['--session', safe, 'pane', 'list'])
      const parsed = JSON.parse(stdout) as { result?: { panes?: Array<{ pane_id?: string }> } }
      const paneId = parsed.result?.panes?.[0]?.pane_id
      if (paneId) {
        await execFileAsync('herdr', ['--session', safe, 'pane', 'run', paneId, command])
        return
      }
    } catch {
      // Fall back to detached shell execution if local herdr daemon is unavailable.
    }
    await execFileAsync('bash', ['-lc', command], { cwd })
  }

  attachCommand(session: string): string {
    return `herdr attach --session ${normalizeMuxSession(session)}`
  }

  remoteLaunchShellCommand(session: string, command: string, cwd: string): string {
    const safe = normalizeMuxSession(session)
    const scriptPath = `/tmp/difflab-${safe}.sh`
    const encoded = Buffer.from(command, 'utf8').toString('base64')
    const cwdExpr = cwd === '$HOME' ? '"$HOME"' : shellQuote(cwd)
    return `printf '%s' ${shellQuote(encoded)} | base64 -d > ${scriptPath} && chmod 700 ${scriptPath} && cd ${cwdExpr} && (command -v herdr >/dev/null 2>&1 && herdr session start --name ${safe} --cwd ${cwdExpr} >/dev/null 2>&1 || true) && nohup bash ${scriptPath} >/tmp/${safe}.log 2>&1 &`
  }
}

// Helpers ---------------------------------------------------------------------
function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}
