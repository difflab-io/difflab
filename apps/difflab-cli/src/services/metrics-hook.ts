import { loadDifflabConfig, resolveDifflabPaths } from 'difflab-config'
import {
  DifflabDb,
  FlowRunModelUsageModel,
  ModelPricingCatalogModel,
  type FlowRunModelUsageInput,
  type ModelPricingCatalogEntry,
} from 'difflab-db'
import { isObject, lstatOrNull, readTextOrNull } from 'utils/fsx'

// Constants -------------------------------------------------------------------
/** Microdollars per US dollar (`$1.00 = 1,000,000` micros); integer storage avoids floating-point drift on sub-cent LLM token costs. */
const USD_MICROS_PER_DOLLAR = 1_000_000

/** Maximum transcript file size read during hook ingestion (20 MiB) to keep hooks fast and fail-open. */
const MAX_TRANSCRIPT_BYTES = 20 * 1024 * 1024

/** Canonical harnesses supported by `difflab metrics hook --harness <name>`. */
export const SUPPORTED_HARNESSES = [
  'agy',
  'claude-code',
  'codex',
  'cursor',
  'opencode',
  'pi',
] as const

const HARNESS_ALIASES: Readonly<Record<string, SupportedHarness>> = {
  agy: 'agy',
  antigravity: 'agy',
  claude: 'claude-code',
  'claude-code': 'claude-code',
  claude_code: 'claude-code',
  codex: 'codex',
  cursor: 'cursor',
  opencode: 'opencode',
  pi: 'pi',
}

// Types -----------------------------------------------------------------------
/** Supported canonical coding-agent harness identifier. */
export type SupportedHarness = (typeof SUPPORTED_HARNESSES)[number]

/** Extracted aggregate and per-model token and USD spend fields from a harness hook payload. */
export type ParsedHarnessUsage = {
  tokensInput: number | null
  tokensOutput: number | null
  tokensCached: number | null
  costUsdMicros: number | null
  modelUsage: FlowRunModelUsageInput[]
}

/** Options for extracting usage metadata from a harness hook stdin payload and optional transcript. */
export type ExtractHarnessUsageOptions = {
  raw: string
  harness: SupportedHarness
  catalogEntries?: readonly ModelPricingCatalogEntry[]
}

/** Options for running the fail-open `difflab metrics hook` handler. */
export type RunMetricsHookOptions = {
  harness: SupportedHarness | string
  flowRunId?: string
  home?: string
  stdinText?: string
}

type ModelBucket = {
  harness: SupportedHarness | null
  model: string
  tokensInput: number
  tokensOutput: number
  tokensCached: number
  costUsdMicros: number
  calls: number
}

// API -------------------------------------------------------------------------
/** Normalize a CLI harness identifier (accepting legacy `claude` alias) to its canonical slug. */
export function normalizeHarnessId(raw: string): SupportedHarness | null {
  const key = raw.trim().toLowerCase()
  if (!key) return null
  return Object.hasOwn(HARNESS_ALIASES, key) ? HARNESS_ALIASES[key]! : null
}

/** Parse usage metadata from a harness JSON hook payload (tolerant of common provider shapes). */
export function parseHarnessUsagePayload(
  raw: string,
  catalogEntries?: readonly ModelPricingCatalogEntry[],
  harness?: SupportedHarness,
): ParsedHarnessUsage | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (!isObject(parsed)) return null
    return parseUsageObject(parsed, catalogEntries, harness)
  } catch {
    return null
  }
}

/**
 * Extract aggregate and per-model usage metadata from a harness hook stdin payload,
 * reading referenced JSONL transcript files (`transcript_path` / `transcriptPath` / `rollout_path`)
 * when inline usage is absent.
 */
export async function extractHarnessUsage(
  options: ExtractHarnessUsageOptions,
): Promise<ParsedHarnessUsage | null> {
  const trimmed = options.raw.trim()
  if (!trimmed) return null

  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return null
  }
  if (!isObject(parsed)) return null

  const inline = parseUsageObject(parsed, options.catalogEntries, options.harness)
  if (inline && inline.modelUsage.length > 0) {
    return inline
  }

  const transcriptPath = readTranscriptPath(parsed)
  if (transcriptPath) {
    const fromTranscript = await parseTranscriptFile(
      transcriptPath,
      options.harness,
      options.catalogEntries,
      readModelName(parsed),
    )
    if (fromTranscript) {
      return fromTranscript
    }
  }

  return inline
}

/**
 * Fail-open handler for `difflab metrics hook --harness <name> [--flow-run-id <uuid>]`.
 * Always exits cleanly when usage is missing so hooks never block a developer's harness.
 */
export async function runMetricsHook(
  options: RunMetricsHookOptions,
): Promise<{ attached: boolean; flowRunId: string | null }> {
  const harness = normalizeHarnessId(options.harness)
  if (!harness) {
    return { attached: false, flowRunId: null }
  }

  const payloadText = options.stdinText !== undefined ? options.stdinText : await readStdinIfPiped()
  if (!payloadText.trim()) {
    return { attached: false, flowRunId: null }
  }

  const paths = options.home
    ? loadDifflabConfig({ root: options.home }).paths
    : resolveDifflabPaths()
  const dbFile = await lstatOrNull(paths.database)
  if (!dbFile) {
    return { attached: false, flowRunId: null }
  }

  let db: DifflabDb | null = null
  try {
    db = await DifflabDb.open({ mode: 'local', stateDir: paths.root })
    const pricingCatalog = await db.catalog.listModelPricing()
    const usage = await extractHarnessUsage({
      raw: payloadText,
      harness,
      catalogEntries: pricingCatalog,
    })
    if (!usage) {
      return { attached: false, flowRunId: null }
    }
    const updated = await db.sqliteMetrics?.attachUsage({
      flowRunId: options.flowRunId,
      tokensInput: usage.tokensInput,
      tokensOutput: usage.tokensOutput,
      tokensCached: usage.tokensCached,
      costUsdMicros: usage.costUsdMicros,
      modelUsage: usage.modelUsage.length > 0 ? usage.modelUsage : undefined,
    })
    return { attached: Boolean(updated), flowRunId: updated?.id ?? null }
  } catch {
    return { attached: false, flowRunId: null }
  } finally {
    if (db) {
      await db.close().catch(() => {})
    }
  }
}

// Helpers ---------------------------------------------------------------------
function parseUsageObject(
  parsed: Record<string, unknown>,
  catalogEntries?: readonly ModelPricingCatalogEntry[],
  harness?: SupportedHarness,
): ParsedHarnessUsage | null {
  const rawList = Array.isArray(parsed.modelUsage)
    ? parsed.modelUsage
    : Array.isArray(parsed.models)
      ? parsed.models
      : null

  if (rawList && rawList.length > 0) {
    const buckets = new Map<string, ModelBucket>()
    for (const item of rawList) {
      if (!isObject(item)) continue
      const rawModel = readModelName(item) ?? readModelName(parsed)
      if (!rawModel) continue
      const itemHarness =
        (typeof item.harness === 'string' ? normalizeHarnessId(item.harness) : null) ??
        harness ??
        null
      const extracted = readUsageFields(item, parsed)
      if (!hasAnyMetric(extracted)) continue
      const calls = readPositiveInt(item.calls) ?? 1
      addToBuckets(buckets, {
        harness: itemHarness,
        rawModel,
        tokensInput: extracted.tokensInput ?? 0,
        tokensOutput: extracted.tokensOutput ?? 0,
        tokensCached: extracted.tokensCached ?? 0,
        explicitCostUsdMicros: extracted.costUsdMicros,
        calls,
        catalogEntries,
      })
    }
    if (buckets.size > 0) {
      return finalizeBuckets(buckets)
    }
  }

  const usageObj = isObject(parsed.usage)
    ? parsed.usage
    : isObject(parsed.usageMetadata)
      ? parsed.usageMetadata
      : isObject(parsed.tokens)
        ? parsed.tokens
        : parsed

  const extracted = readUsageFields(usageObj, parsed)
  const model = readModelName(usageObj) ?? readModelName(parsed)
  const costUsdMicros =
    extracted.costUsdMicros ??
    (model && (extracted.tokensInput !== null || extracted.tokensOutput !== null)
      ? ModelPricingCatalogModel.estimateCostUsdMicros({
          model,
          tokensInput: extracted.tokensInput ?? 0,
          tokensOutput: extracted.tokensOutput ?? 0,
          tokensCached: extracted.tokensCached ?? 0,
          catalogEntries,
        })
      : null)

  if (
    extracted.tokensInput === null &&
    extracted.tokensOutput === null &&
    extracted.tokensCached === null &&
    costUsdMicros === null
  ) {
    return null
  }

  const modelUsage: FlowRunModelUsageInput[] = []
  if (model && harness) {
    modelUsage.push({
      harness,
      model: FlowRunModelUsageModel.shortModelName(model),
      tokensInput: extracted.tokensInput ?? 0,
      tokensOutput: extracted.tokensOutput ?? 0,
      tokensCached: extracted.tokensCached ?? 0,
      costUsdMicros: costUsdMicros ?? 0,
      calls: readPositiveInt(usageObj.calls ?? parsed.calls) ?? 1,
    })
  }

  return {
    tokensInput: extracted.tokensInput,
    tokensOutput: extracted.tokensOutput,
    tokensCached: extracted.tokensCached,
    costUsdMicros,
    modelUsage,
  }
}

type TranscriptParseState = {
  harness: SupportedHarness
  catalogEntries: readonly ModelPricingCatalogEntry[] | undefined
  buckets: Map<string, ModelBucket>
  activeModel: string | null
  codexCumulative: {
    model: string
    input: number
    output: number
    cached: number
    calls: number
  } | null
  seenMessageIds: Map<
    string,
    {
      model: string
      tokensInput: number
      tokensOutput: number
      tokensCached: number
      costUsdMicros: number | null
    }
  >
}

async function parseTranscriptFile(
  filePath: string,
  harness: SupportedHarness,
  catalogEntries: readonly ModelPricingCatalogEntry[] | undefined,
  fallbackModel: string | null,
): Promise<ParsedHarnessUsage | null> {
  try {
    const info = await lstatOrNull(filePath)
    if (!info || !info.isFile() || info.size > MAX_TRANSCRIPT_BYTES) return null
    const text = await readTextOrNull(filePath)
    if (!text?.trim()) return null

    const state: TranscriptParseState = {
      harness,
      catalogEntries,
      buckets: new Map<string, ModelBucket>(),
      activeModel: fallbackModel,
      codexCumulative: null,
      seenMessageIds: new Map(),
    }

    for (const rawLine of text.split(/\r?\n/)) {
      const obj = parseJsonLine(rawLine)
      if (!obj) continue
      state.activeModel = detectLineModel(obj, state.activeModel)
      if (handleCodexTokenEvent(obj, state)) continue
      if (handleMessageUsageEvent(obj, state)) continue
      handleGenericUsageEvent(obj, state)
    }

    flushTranscriptState(state)
    return state.buckets.size > 0 ? finalizeBuckets(state.buckets) : null
  } catch {
    return null
  }
}

function parseJsonLine(rawLine: string): Record<string, unknown> | null {
  const line = rawLine.trim()
  if (!line) return null
  try {
    const parsed: unknown = JSON.parse(line)
    return isObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

function detectLineModel(obj: Record<string, unknown>, current: string | null): string | null {
  if (obj.type === 'model_change' && typeof obj.modelId === 'string' && obj.modelId.trim()) {
    return obj.modelId.trim()
  }
  if (obj.type === 'turn_context' && isObject(obj.payload)) {
    const turnModel = readModelName(obj.payload)
    if (turnModel) return turnModel
  }
  if (isObject(obj.attachment) && obj.attachment.type === 'model') {
    const identity = isObject(obj.attachment.identity) ? obj.attachment.identity : null
    if (identity && typeof identity.modelId === 'string' && identity.modelId.trim()) {
      return identity.modelId.trim()
    }
  }
  return current
}

function handleCodexTokenEvent(obj: Record<string, unknown>, state: TranscriptParseState): boolean {
  if (
    obj.type !== 'event_msg' ||
    !isObject(obj.payload) ||
    obj.payload.type !== 'token_count' ||
    !isObject(obj.payload.info)
  ) {
    return false
  }
  const infoObj = obj.payload.info
  const model = readModelName(obj.payload) ?? state.activeModel ?? 'gpt-5-codex'

  if (isObject(infoObj.last_token_usage)) {
    const last = infoObj.last_token_usage
    const rawIn = readNonNegativeInt(last.input_tokens) ?? 0
    const cached = readNonNegativeInt(last.cached_input_tokens) ?? 0
    const out = readNonNegativeInt(last.output_tokens) ?? 0
    const uncachedIn = Math.max(0, rawIn - cached)
    if (uncachedIn > 0 || out > 0 || cached > 0) {
      addToBuckets(state.buckets, {
        harness: state.harness,
        rawModel: model,
        tokensInput: uncachedIn,
        tokensOutput: out,
        tokensCached: cached,
        explicitCostUsdMicros: null,
        calls: 1,
        catalogEntries: state.catalogEntries,
      })
    }
    return true
  }

  if (isObject(infoObj.total_token_usage)) {
    const total = infoObj.total_token_usage
    const rawIn = readNonNegativeInt(total.input_tokens) ?? 0
    const cached = readNonNegativeInt(total.cached_input_tokens) ?? 0
    const out = readNonNegativeInt(total.output_tokens) ?? 0
    if (!state.codexCumulative) {
      state.codexCumulative = { model, input: rawIn, output: out, cached, calls: 1 }
    } else {
      state.codexCumulative.model = model
      state.codexCumulative.input = Math.max(state.codexCumulative.input, rawIn)
      state.codexCumulative.output = Math.max(state.codexCumulative.output, out)
      state.codexCumulative.cached = Math.max(state.codexCumulative.cached, cached)
      state.codexCumulative.calls += 1
    }
    return true
  }

  return true
}

function handleMessageUsageEvent(
  obj: Record<string, unknown>,
  state: TranscriptParseState,
): boolean {
  if (!isObject(obj.message) || !isObject(obj.message.usage)) return false
  const msg = obj.message
  const rawModel = readModelName(msg) ?? state.activeModel
  if (!rawModel || rawModel === '<synthetic>') return true

  const extracted = readUsageFields(msg.usage as Record<string, unknown>, msg)
  if (!hasAnyMetric(extracted)) return true

  const messageKey = readMessageKey(msg, obj)
  if (messageKey) {
    state.seenMessageIds.set(messageKey, {
      model: rawModel,
      tokensInput: extracted.tokensInput ?? 0,
      tokensOutput: extracted.tokensOutput ?? 0,
      tokensCached: extracted.tokensCached ?? 0,
      costUsdMicros: extracted.costUsdMicros,
    })
  } else {
    addToBuckets(state.buckets, {
      harness: state.harness,
      rawModel,
      tokensInput: extracted.tokensInput ?? 0,
      tokensOutput: extracted.tokensOutput ?? 0,
      tokensCached: extracted.tokensCached ?? 0,
      explicitCostUsdMicros: extracted.costUsdMicros,
      calls: 1,
      catalogEntries: state.catalogEntries,
    })
  }
  return true
}

function handleGenericUsageEvent(obj: Record<string, unknown>, state: TranscriptParseState): void {
  const turnUsage = pickUsageSubobject(obj)
  if (!turnUsage) return
  const rawModel = readModelName(obj) ?? readModelName(turnUsage) ?? state.activeModel
  if (!rawModel || rawModel === '<synthetic>') return
  const extracted = readUsageFields(turnUsage, obj)
  if (!hasAnyMetric(extracted)) return
  addToBuckets(state.buckets, {
    harness: state.harness,
    rawModel,
    tokensInput: extracted.tokensInput ?? 0,
    tokensOutput: extracted.tokensOutput ?? 0,
    tokensCached: extracted.tokensCached ?? 0,
    explicitCostUsdMicros: extracted.costUsdMicros,
    calls: 1,
    catalogEntries: state.catalogEntries,
  })
}

function flushTranscriptState(state: TranscriptParseState): void {
  for (const item of state.seenMessageIds.values()) {
    addToBuckets(state.buckets, {
      harness: state.harness,
      rawModel: item.model,
      tokensInput: item.tokensInput,
      tokensOutput: item.tokensOutput,
      tokensCached: item.tokensCached,
      explicitCostUsdMicros: item.costUsdMicros,
      calls: 1,
      catalogEntries: state.catalogEntries,
    })
  }

  if (state.buckets.size === 0 && state.codexCumulative) {
    const cum = state.codexCumulative
    const uncachedIn = Math.max(0, cum.input - cum.cached)
    if (uncachedIn > 0 || cum.output > 0 || cum.cached > 0) {
      addToBuckets(state.buckets, {
        harness: state.harness,
        rawModel: cum.model,
        tokensInput: uncachedIn,
        tokensOutput: cum.output,
        tokensCached: cum.cached,
        explicitCostUsdMicros: null,
        calls: cum.calls,
        catalogEntries: state.catalogEntries,
      })
    }
  }
}

function readMessageKey(
  msg: Record<string, unknown>,
  parent: Record<string, unknown>,
): string | null {
  if (typeof msg.id === 'string' && msg.id.trim()) return msg.id.trim()
  if (typeof parent.requestId === 'string' && parent.requestId.trim()) {
    return parent.requestId.trim()
  }
  return null
}

function pickUsageSubobject(obj: Record<string, unknown>): Record<string, unknown> | null {
  for (const key of ['usage', 'usageMetadata', 'tokenUsage', 'tokens'] as const) {
    const val = obj[key]
    if (isObject(val)) return val
  }
  return null
}

function readUsageFields(
  usage: Record<string, unknown>,
  parent: Record<string, unknown>,
): {
  tokensInput: number | null
  tokensOutput: number | null
  tokensCached: number | null
  costUsdMicros: number | null
} {
  const cacheObj = isObject(usage.cache) ? usage.cache : null
  const costObj = isObject(usage.cost) ? usage.cost : isObject(parent.cost) ? parent.cost : null

  const rawTokensInput = readNonNegativeInt(
    usage.tokensInput ??
      usage.input_tokens ??
      usage.prompt_tokens ??
      usage.promptTokenCount ??
      usage.input,
  )
  const tokensOutput = readNonNegativeInt(
    usage.tokensOutput ??
      usage.output_tokens ??
      usage.completion_tokens ??
      usage.candidatesTokenCount ??
      usage.output,
  )
  const tokensCached = readNonNegativeInt(
    usage.tokensCached ??
      usage.cache_read_input_tokens ??
      usage.cached_input_tokens ??
      usage.cached_tokens ??
      usage.cachedContentTokenCount ??
      usage.cacheRead ??
      cacheObj?.read,
  )

  // OpenAI/Codex `input_tokens` paired with `cached_input_tokens` includes cached tokens.
  const tokensInput =
    rawTokensInput !== null &&
    usage.cached_input_tokens !== undefined &&
    tokensCached !== null &&
    rawTokensInput >= tokensCached
      ? rawTokensInput - tokensCached
      : rawTokensInput

  const costUsdMicros =
    readNonNegativeInt(
      usage.costUsdMicros ??
        usage.cost_usd_micros ??
        parent.costUsdMicros ??
        parent.cost_usd_micros,
    ) ??
    readUsdToMicros(
      usage.costUsd ??
        usage.cost_usd ??
        costObj?.total ??
        parent.costUsd ??
        parent.cost_usd ??
        parent.total_cost_usd ??
        (typeof parent.cost === 'number' ? parent.cost : undefined),
    )

  return { tokensInput, tokensOutput, tokensCached, costUsdMicros }
}

function addToBuckets(
  buckets: Map<string, ModelBucket>,
  input: {
    harness: SupportedHarness | null
    rawModel: string
    tokensInput: number
    tokensOutput: number
    tokensCached: number
    explicitCostUsdMicros: number | null
    calls: number
    catalogEntries?: readonly ModelPricingCatalogEntry[]
  },
): void {
  const model = FlowRunModelUsageModel.shortModelName(input.rawModel)
  if (!model) return
  const estimated =
    input.explicitCostUsdMicros ??
    ModelPricingCatalogModel.estimateCostUsdMicros({
      model,
      tokensInput: input.tokensInput,
      tokensOutput: input.tokensOutput,
      tokensCached: input.tokensCached,
      catalogEntries: input.catalogEntries,
    }) ??
    0

  const key = `${input.harness ?? ''}::${model}`
  const existing = buckets.get(key)
  if (existing) {
    existing.tokensInput += input.tokensInput
    existing.tokensOutput += input.tokensOutput
    existing.tokensCached += input.tokensCached
    existing.costUsdMicros += estimated
    existing.calls += input.calls
  } else {
    buckets.set(key, {
      harness: input.harness,
      model,
      tokensInput: input.tokensInput,
      tokensOutput: input.tokensOutput,
      tokensCached: input.tokensCached,
      costUsdMicros: estimated,
      calls: input.calls,
    })
  }
}

function finalizeBuckets(buckets: Map<string, ModelBucket>): ParsedHarnessUsage {
  const modelUsage: FlowRunModelUsageInput[] = [...buckets.values()].map((b) => ({
    harness: b.harness,
    model: b.model,
    tokensInput: b.tokensInput,
    tokensOutput: b.tokensOutput,
    tokensCached: b.tokensCached,
    costUsdMicros: b.costUsdMicros,
    calls: b.calls,
  }))
  const summary = FlowRunModelUsageModel.summarize(modelUsage)!
  return {
    tokensInput: summary.tokensInput,
    tokensOutput: summary.tokensOutput,
    tokensCached: summary.tokensCached,
    costUsdMicros: summary.costUsdMicros,
    modelUsage,
  }
}

function readTranscriptPath(obj: Record<string, unknown>): string | null {
  for (const key of [
    'transcript_path',
    'transcriptPath',
    'rollout_path',
    'session_path',
  ] as const) {
    const val = obj[key]
    if (typeof val === 'string' && val.trim()) {
      return val.trim()
    }
  }
  return null
}

function readModelName(obj: Record<string, unknown>): string | null {
  for (const key of ['model', 'modelName', 'modelId', 'modelID'] as const) {
    const val = obj[key]
    if (typeof val === 'string' && val.trim() && val.trim() !== 'auto') {
      return val.trim()
    }
  }
  return null
}

function hasAnyMetric(extracted: {
  tokensInput: number | null
  tokensOutput: number | null
  tokensCached: number | null
  costUsdMicros: number | null
}): boolean {
  return (
    extracted.tokensInput !== null ||
    extracted.tokensOutput !== null ||
    extracted.tokensCached !== null ||
    extracted.costUsdMicros !== null
  )
}

function readNonNegativeInt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.round(value)
  }
  return null
}

function readPositiveInt(value: unknown): number | null {
  const num = readNonNegativeInt(value)
  return num !== null && num > 0 ? num : null
}

/** Convert a non-negative USD amount into integer microdollars (`1 USD = 1,000,000` micros). */
function readUsdToMicros(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.round(value * USD_MICROS_PER_DOLLAR)
  }
  return null
}

async function readStdinIfPiped(): Promise<string> {
  if (process.stdin.isTTY) return ''
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}
