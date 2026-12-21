// Constants -------------------------------------------------------------------
/** Priority order used when resolving `harnesses.default = 'auto'`. */
export const HARNESS_AUTO_ORDER = ['agy', 'claude', 'codex', 'opencode', 'pi', 'cursor'] as const

/** Per-harness default CLI options merged with optional caller overrides. */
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
/** Supported coding harness identifiers (`auto` picks the first installed CLI). */
export type CodingHarnessKind = 'auto' | 'agy' | 'claude' | 'codex' | 'opencode' | 'pi' | 'cursor'

/** Concrete (non-`auto`) coding harness identifier. */
export type ResolvedHarnessKind = Exclude<CodingHarnessKind, 'auto'>

/** Permission mode passed to coding harness CLIs. */
export type HarnessPermissionMode = 'bypass' | 'full-auto' | 'default'

/** Structured or plain output format emitted by coding harness CLIs. */
export type HarnessOutputFormat = 'stream-json' | 'json' | 'text'

/** Post-turn handoff mode for interactive terminals (`resume-interactive` or `exit`). */
export type HarnessPostRunMode = 'resume-interactive' | 'exit'

/** Per-harness CLI configuration options passed to adapter command builders. */
export type CodingHarnessEntryConfig = {
  binary?: string | undefined
  permissionMode?: HarnessPermissionMode | undefined
  outputFormat?: HarnessOutputFormat | undefined
  postRun?: HarnessPostRunMode | undefined
  model?: string | undefined
  extraArgs: string[]
}

/** Collection of default and per-harness CLI override options. */
export type CodingHarnessesConfig = {
  default: CodingHarnessKind
  agy?: CodingHarnessEntryConfig | undefined
  claude?: CodingHarnessEntryConfig | undefined
  codex?: CodingHarnessEntryConfig | undefined
  opencode?: CodingHarnessEntryConfig | undefined
  pi?: CodingHarnessEntryConfig | undefined
  cursor?: CodingHarnessEntryConfig | undefined
}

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

/** Declarative specification passed to `defineCodingHarnessAdapter`. */
export type CodingHarnessAdapterDefinition = {
  readonly kind: ResolvedHarnessKind
  readonly defaultBinary: string
  readonly buildExecCommand: (input: HarnessExecInput, bin: string) => HarnessCommandSpec
  readonly parseStreamLine: (line: string) => HarnessStreamEvent | null
  readonly formatDisplayEvent: (event: HarnessStreamEvent) => string | null
  readonly buildResumeCommand?: (
    conversationId: string,
    config: CodingHarnessEntryConfig,
    bin: string,
  ) => HarnessCommandSpec | null
}

// API -------------------------------------------------------------------------
/** Define a declarative Vite-style `CodingHarnessAdapter` with automatic binary resolution. */
export function defineCodingHarnessAdapter(
  spec: CodingHarnessAdapterDefinition,
): CodingHarnessAdapter {
  const resolveBinary = (config: CodingHarnessEntryConfig): string =>
    (config.binary ?? '').trim() || spec.defaultBinary

  return {
    kind: spec.kind,
    resolveBinary,
    buildExecCommand(input: HarnessExecInput): HarnessCommandSpec {
      return spec.buildExecCommand(input, resolveBinary(input.config))
    },
    parseStreamLine: spec.parseStreamLine,
    formatDisplayEvent: spec.formatDisplayEvent,
    buildResumeCommand(
      conversationId: string,
      config: CodingHarnessEntryConfig,
    ): HarnessCommandSpec | null {
      if (!spec.buildResumeCommand || !conversationId.trim()) return null
      return spec.buildResumeCommand(conversationId.trim(), config, resolveBinary(config))
    },
  }
}
