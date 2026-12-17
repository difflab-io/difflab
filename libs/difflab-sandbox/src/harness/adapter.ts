import { spawnSync } from 'node:child_process'
import type {
  CodingHarnessEntryConfig,
  CodingHarnessesConfig,
  CodingHarnessKind,
  HarnessPostRunMode,
} from 'difflab-config'
import { AgyHarnessAdapter } from './agy.js'
import { ClaudeHarnessAdapter } from './claude.js'
import { CodexHarnessAdapter } from './codex.js'
import { CursorHarnessAdapter } from './cursor.js'
import { OpenCodeHarnessAdapter } from './opencode.js'
import { PiHarnessAdapter } from './pi.js'

// Constants -------------------------------------------------------------------
/** Priority order used when resolving `harnesses.default = 'auto'`. */
export const HARNESS_AUTO_ORDER = ['agy', 'claude', 'codex', 'opencode', 'pi', 'cursor'] as const

/** Per-harness default configuration merged with optional overrides from `$DIFFLAB_HOME/config.yaml`. */
export const DEFAULT_HARNESS_ENTRIES: Record<ResolvedHarnessKind, CodingHarnessEntryConfig> = {
  agy: {
    binary: 'agy',
    permissionMode: 'bypass',
    outputFormat: 'stream-json',
    postRun: 'resume-interactive',
    extraArgs: [],
  },
  claude: {
    binary: 'claude',
    permissionMode: 'bypass',
    outputFormat: 'stream-json',
    postRun: 'resume-interactive',
    extraArgs: [],
  },
  codex: {
    binary: 'codex',
    permissionMode: 'bypass',
    outputFormat: 'json',
    postRun: 'resume-interactive',
    extraArgs: [],
  },
  opencode: {
    binary: 'opencode',
    permissionMode: 'default',
    outputFormat: 'json',
    postRun: 'exit',
    extraArgs: [],
  },
  pi: {
    binary: 'pi',
    permissionMode: 'default',
    outputFormat: 'json',
    postRun: 'exit',
    extraArgs: [],
  },
  cursor: {
    binary: 'cursor-agent',
    permissionMode: 'bypass',
    outputFormat: 'stream-json',
    postRun: 'exit',
    extraArgs: [],
  },
}

// Types -----------------------------------------------------------------------
/** Concrete (non-`auto`) coding harness identifier. */
export type ResolvedHarnessKind = Exclude<CodingHarnessKind, 'auto'>

/** Command invocation descriptor returned by a `CodingHarnessAdapter`. */
export type HarnessCommandSpec = {
  readonly bin: string
  readonly args: readonly string[]
}

/** Input passed to `CodingHarnessAdapter.buildExecCommand`. */
export type HarnessExecInput = {
  readonly prompt: string
  readonly config: CodingHarnessEntryConfig
}

/** Normalized token/cost usage summary for one model within a harness run. */
export type HarnessModelUsage = {
  readonly harness: string
  readonly model: string
  readonly tokensInput: number
  readonly tokensOutput: number
  readonly tokensCached: number
  readonly costUsdMicros: number
  readonly turns: number
}

/** Optional token usage emitted inside a `result` stream event. */
export type HarnessResultUsage = {
  readonly model?: string
  readonly tokensInput: number
  readonly tokensOutput: number
  readonly tokensCached: number
  readonly costUsdMicros?: number
}

/** Normalized stream event emitted while parsing coding harness JSON output. */
export type HarnessStreamEvent =
  | { readonly type: 'init'; readonly conversationId: string }
  | { readonly type: 'text_delta'; readonly text: string }
  | { readonly type: 'step_start'; readonly stepIndex: number; readonly stepType: string }
  | { readonly type: 'step_done'; readonly stepIndex: number; readonly stepType: string }
  | {
      readonly type: 'result'
      readonly status: string
      readonly durationSeconds?: number
      readonly usage?: HarnessResultUsage
    }

/** Contract implemented by each coding harness adapter (`agy`, `claude`, `codex`, `opencode`, `pi`, `cursor`). */
export interface CodingHarnessAdapter {
  readonly kind: ResolvedHarnessKind
  resolveBinary(config: CodingHarnessEntryConfig): string
  buildExecCommand(input: HarnessExecInput): HarnessCommandSpec
  parseStreamLine(line: string): HarnessStreamEvent | null
  formatDisplayEvent(event: HarnessStreamEvent): string | null
  buildResumeCommand(
    conversationId: string,
    config: CodingHarnessEntryConfig,
  ): HarnessCommandSpec | null
}

export type {
  CodingHarnessEntryConfig,
  CodingHarnessesConfig,
  CodingHarnessKind,
  HarnessPostRunMode,
}

// API -------------------------------------------------------------------------
export { AgyHarnessAdapter } from './agy.js'
export { ClaudeHarnessAdapter } from './claude.js'
export { CodexHarnessAdapter } from './codex.js'
export { CursorHarnessAdapter } from './cursor.js'
export { OpenCodeHarnessAdapter } from './opencode.js'
export { PiHarnessAdapter } from './pi.js'

/** Return the concrete `CodingHarnessAdapter` for `kind`. */
export function getHarnessAdapter(kind: ResolvedHarnessKind): CodingHarnessAdapter {
  switch (kind) {
    case 'agy':
      return new AgyHarnessAdapter()
    case 'claude':
      return new ClaudeHarnessAdapter()
    case 'codex':
      return new CodexHarnessAdapter()
    case 'opencode':
      return new OpenCodeHarnessAdapter()
    case 'pi':
      return new PiHarnessAdapter()
    case 'cursor':
      return new CursorHarnessAdapter()
  }
}

/** Resolve the effective configuration for `kind` by merging `DEFAULT_HARNESS_ENTRIES` with user overrides. */
export function resolveHarnessEntryConfig(
  kind: ResolvedHarnessKind,
  harnesses?: CodingHarnessesConfig,
): CodingHarnessEntryConfig {
  const base = DEFAULT_HARNESS_ENTRIES[kind]
  const override = harnesses?.[kind]
  if (!override) return base
  return {
    ...base,
    ...override,
    binary: override.binary ?? base.binary,
    extraArgs: override.extraArgs ?? base.extraArgs,
  }
}

/** Resolve `preferred` (or `'auto'`) to a concrete harness kind by probing `PATH` in `HARNESS_AUTO_ORDER`. */
export function resolveHarnessKind(
  preferred: CodingHarnessKind,
  harnesses: CodingHarnessesConfig,
  isBinaryAvailable: (bin: string) => boolean = defaultBinaryCheck,
): ResolvedHarnessKind {
  if (preferred !== 'auto') return preferred
  if (harnesses.default !== 'auto') return harnesses.default
  for (const candidate of HARNESS_AUTO_ORDER) {
    const adapter = getHarnessAdapter(candidate)
    const entry = resolveHarnessEntryConfig(candidate, harnesses)
    const bin = adapter.resolveBinary(entry)
    if (isBinaryAvailable(bin)) {
      return candidate
    }
  }
  return 'agy'
}

/** Build the standard `/difflab-flow go <flowName>` prompt text with optional extra instructions. */
export function buildFlowPrompt(flowName: string, prompt?: string): string {
  const header = `/difflab-flow go ${flowName}`
  const trimmed = prompt?.trim()
  return trimmed ? `${header}\n\n${trimmed}` : header
}

// Helpers ---------------------------------------------------------------------
function defaultBinaryCheck(bin: string): boolean {
  try {
    const res = spawnSync('which', [bin], { stdio: 'ignore' })
    return res.status === 0
  } catch {
    return false
  }
}
