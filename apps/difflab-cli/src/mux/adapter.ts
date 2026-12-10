import type { MuxBackend } from 'difflab-db'
import { HerdrMuxAdapter } from './herdr.js'
import { TmuxMuxAdapter } from './tmux.js'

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
export { HerdrMuxAdapter } from './herdr.js'
export { TmuxMuxAdapter } from './tmux.js'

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

/** POSIX single-quote helper shared by multiplexer adapters. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}
