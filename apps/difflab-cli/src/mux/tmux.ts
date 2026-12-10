import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { MuxBackend } from 'difflab-db'
import { normalizeMuxSession, shellQuote, type MuxAdapter } from './adapter.js'

// Constants -------------------------------------------------------------------
const execFileAsync = promisify(execFile)

// API -------------------------------------------------------------------------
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
    return `printf '%s' ${shellQuote(encoded)} | base64 -d > ${scriptPath} && chmod 700 ${scriptPath} && (tmux has-session -t ${safe} 2>/dev/null || tmux new-session -d -s ${safe} -c ${cwdExpr}) && tmux send-keys -t ${safe} "bash -l ${scriptPath}" C-m`
  }
}
