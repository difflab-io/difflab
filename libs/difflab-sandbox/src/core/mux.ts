import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { MuxBackend } from 'difflab-db'

// Constants -------------------------------------------------------------------
const execFileAsync = promisify(execFile)

/** Dedicated multiplexer session name used for Difflab flow runs. */
export const DIFFLAB_FLOWS_SESSION = 'difflab-flows'

// Types -----------------------------------------------------------------------
/** Injectable command executor used by `MuxAdapter` implementations (for tests and custom runtimes). */
export type MuxCommandRunner = (
  file: string,
  args: readonly string[],
  options?: { readonly cwd?: string; readonly env?: NodeJS.ProcessEnv },
) => Promise<{ readonly stdout: string; readonly stderr: string }>

/** Options for constructing a `MuxAdapter`. */
export type MuxAdapterOptions = {
  readonly runCommand?: MuxCommandRunner
  readonly worktreesDir?: string
  readonly fallbackToShell?: boolean
}

/** Input parameters for launching a flow inside a dedicated mux tab/window. */
export type MuxLaunchWindowInput = {
  readonly session: string
  readonly windowName: string
  readonly command: string
  readonly cwd: string
  readonly repoRoot?: string
  readonly repoName?: string
  readonly branchName?: string
  readonly baseRef?: string
  readonly worktreePath?: string
  readonly env?: Record<string, string>
}

/** Coordinates returned after launching a flow in a mux tab/window. */
export type MuxLaunchWindowResult = {
  readonly backend: MuxBackend
  readonly session: string
  readonly windowName: string
  readonly targetId: string
  readonly worktreeCwd: string
  readonly attachCommand: string
}

/** Summary of an existing mux tab or window inside a session. */
export type MuxWindowInfo = {
  readonly id: string
  readonly name: string
  readonly active: boolean
}

/** Transport-agnostic terminal multiplexer adapter for `herdr` and `tmux`. */
export interface MuxAdapter {
  readonly backend: MuxBackend
  ensureSession(session: string, cwd: string): Promise<void>
  launchCommand(session: string, command: string, cwd: string): Promise<void>
  launchWindow(input: MuxLaunchWindowInput): Promise<MuxLaunchWindowResult>
  listWindows(session: string): Promise<MuxWindowInfo[]>
  renameWindow(session: string, targetId: string, newName: string): Promise<void>
  closeWindow(session: string, targetId: string): Promise<void>
  removeWorktree?(session: string, targetId: string, worktreePath?: string): Promise<void>
  attachCommand(session: string, windowTarget?: string): string
  remoteLaunchShellCommand(session: string, command: string, cwd: string): string
}

/** Normalized runtime context passed into `defineMuxAdapter` factory callbacks. */
export type MuxAdapterFactoryContext<TOptions extends MuxAdapterOptions = MuxAdapterOptions> = {
  readonly options: TOptions
  readonly runCommand: MuxCommandRunner
  readonly fallbackToShell: boolean
  readonly worktreesDir?: string
}

/** Declarative specification passed to `defineMuxAdapter`. */
export type MuxAdapterDefinition<TOptions extends MuxAdapterOptions = MuxAdapterOptions> = {
  readonly backend: MuxBackend
  readonly create: (ctx: MuxAdapterFactoryContext<TOptions>) => Omit<MuxAdapter, 'backend'>
}

/** Callable factory produced by `defineMuxAdapter`. */
export type MuxAdapterFactory<TOptions extends MuxAdapterOptions = MuxAdapterOptions> = ((
  options?: TOptions,
) => MuxAdapter) & {
  readonly backend: MuxBackend
}

// API -------------------------------------------------------------------------
/** Define a Vite-style `MuxAdapter` factory with default command runner and option normalization. */
export function defineMuxAdapter<TOptions extends MuxAdapterOptions = MuxAdapterOptions>(
  spec: MuxAdapterDefinition<TOptions>,
): MuxAdapterFactory<TOptions> {
  const factory = ((options?: TOptions): MuxAdapter => {
    const resolved = (options ?? {}) as TOptions
    const adapter = spec.create({
      options: resolved,
      runCommand: resolved.runCommand ?? defaultMuxCommandRunner,
      fallbackToShell: resolved.fallbackToShell ?? true,
      worktreesDir: resolved.worktreesDir,
    })
    return {
      backend: spec.backend,
      ...adapter,
    }
  }) as MuxAdapterFactory<TOptions>
  Object.defineProperty(factory, 'backend', { value: spec.backend, enumerable: true })
  return factory
}

/** Normalize a mux session name to safe shell-friendly characters. */
export function sanitizeMuxSessionName(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replaceAll(/[^a-z0-9_-]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, 48)
  return cleaned || DIFFLAB_FLOWS_SESSION
}

/** Normalize a mux window or workspace label (`<flow>-<slug>`, `ok:<label>`, `fail:<label>`, or `<repo>/<label>`). */
export function normalizeMuxWindow(raw: string): string {
  const cleaned = raw
    .trim()
    .replaceAll(/[^a-zA-Z0-9._:/-]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, 64)
  return cleaned || 'flow-run'
}

/** Build the interactive mux attach command executed locally for `backend` and `session`. */
export function buildMuxAttachCommand(
  backend: MuxBackend,
  session: string = DIFFLAB_FLOWS_SESSION,
  windowTarget?: string,
): string {
  const safeSession = sanitizeMuxSessionName(session)
  if (backend === 'herdr') {
    if (windowTarget?.trim()) {
      return `herdr --session ${safeSession} workspace focus ${windowTarget.trim()} && herdr session attach ${safeSession}`
    }
    return `herdr session attach ${safeSession}`
  }
  if (windowTarget?.trim()) {
    return `tmux select-window -t ${safeSession}:${windowTarget.trim()} 2>/dev/null || true; tmux new-session -A -s ${safeSession}`
  }
  return `tmux new-session -A -s ${safeSession}`
}

/** Normalize a mux session identifier to safe alphanumeric/hyphen/underscore characters. */
export function normalizeMuxSession(raw: string): string {
  return sanitizeMuxSessionName(raw)
}

/** POSIX single-quote helper shared by multiplexer adapters. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}

/** Default `MuxCommandRunner` delegating to `node:child_process` `execFile`. */
export const defaultMuxCommandRunner: MuxCommandRunner = async (file, args, options) => {
  const { stdout, stderr } = await execFileAsync(file, [...args], {
    cwd: options?.cwd,
    env: options?.env,
  })
  return { stdout: String(stdout ?? ''), stderr: String(stderr ?? '') }
}
