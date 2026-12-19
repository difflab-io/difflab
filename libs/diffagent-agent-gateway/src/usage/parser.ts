import { homedir } from 'node:os'
import { join } from 'node:path'
import { isObject, lstatOrNull, readTextOrNull } from 'utils/fsx'
import { normalizeHarnessId, type HarnessId } from '../harness.js'

// Constants -------------------------------------------------------------------
/** Microdollars per US dollar (`$1.00 = 1,000,000` micros). */
const USD_MICROS_PER_DOLLAR = 1_000_000

/** Maximum transcript file size read during hook ingestion (20 MiB) to keep hooks fast and fail-open. */
const MAX_TRANSCRIPT_BYTES = 20 * 1024 * 1024

// Types -----------------------------------------------------------------------
/** Harness-agnostic per-model token and optional explicit cost data extracted from a hook payload or transcript. */
export type ModelUsageData = {
  harness: HarnessId | null
  rawModel: string
  tokensInput: number
  tokensOutput: number
  tokensCached: number
  costUsdMicros: number | null
  calls: number
}

/** Extracted aggregate and per-model usage data before consumer-specific model normalization or pricing lookup. */
export type HarnessUsageData = {
  tokensInput: number | null
  tokensOutput: number | null
  tokensCached: number | null
  costUsdMicros: number | null
  rawModel: string | null
  modelUsage: ModelUsageData[]
}

/** Options for extracting usage metadata from a harness hook stdin payload and optional JSONL transcript. */
export type ExtractHarnessUsageOptions = {
  raw: string
  harness: HarnessId
  homeDir?: string
}

/** Options for extracting usage metadata directly from a harness JSONL transcript or event log file. */
export type ExtractTranscriptUsageOptions = {
  filePath: string
  harness: HarnessId
  fallbackModel?: string | null
}

type TranscriptParseState = {
  harness: HarnessId
  items: ModelUsageData[]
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

// API -------------------------------------------------------------------------
/** Parse raw token and cost data from a harness JSON hook payload (tolerant of common provider shapes). */
export function parseRawHarnessUsagePayload(
  raw: string,
  harness?: HarnessId,
): HarnessUsageData | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (!isObject(parsed)) return null
    return parseUsageObject(parsed, harness)
  } catch {
    return null
  }
}

/**
 * Extract aggregate and per-model usage data from a harness hook stdin payload,
 * reading referenced JSONL transcript files (`transcript_path` / `transcriptPath` / `rollout_path`)
 * when inline per-model usage is absent.
 */
export async function extractRawHarnessUsage(
  options: ExtractHarnessUsageOptions,
): Promise<HarnessUsageData | null> {
  const trimmed = options.raw.trim()
  if (!trimmed) return null

  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return null
  }
  if (!isObject(parsed)) return null

  const inline = parseUsageObject(parsed, options.harness)
  if (inline && inline.modelUsage.length > 0) {
    return inline
  }

  const transcriptPath =
    readTranscriptPath(parsed) ??
    resolveFallbackTranscriptPath(options.harness, parsed, options.homeDir ?? homedir())
  if (transcriptPath) {
    const fromTranscript = await parseTranscriptFile(
      transcriptPath,
      options.harness,
      readModelName(parsed),
    )
    if (fromTranscript) {
      return fromTranscript
    }
  }

  return inline
}

/** Extract aggregate and per-model usage data directly from a JSONL transcript or event log file. */
export async function extractHarnessTranscriptUsage(
  options: ExtractTranscriptUsageOptions,
): Promise<HarnessUsageData | null> {
  return await parseTranscriptFile(options.filePath, options.harness, options.fallbackModel ?? null)
}

/** Resolve the standard Agy JSONL transcript path for a given home directory and conversation ID. */
export function resolveAgyTranscriptPath(homeDir: string, conversationId: string): string {
  return join(
    homeDir,
    '.gemini',
    'antigravity-cli',
    'brain',
    conversationId,
    '.system_generated',
    'logs',
    'transcript.jsonl',
  )
}

// Helpers ---------------------------------------------------------------------
function parseUsageObject(
  parsed: Record<string, unknown>,
  harness?: HarnessId,
): HarnessUsageData | null {
  const rawList = Array.isArray(parsed.modelUsage)
    ? parsed.modelUsage
    : Array.isArray(parsed.models)
      ? parsed.models
      : null

  if (rawList && rawList.length > 0) {
    const items: ModelUsageData[] = []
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
      items.push({
        harness: itemHarness,
        rawModel,
        tokensInput: extracted.tokensInput ?? 0,
        tokensOutput: extracted.tokensOutput ?? 0,
        tokensCached: extracted.tokensCached ?? 0,
        costUsdMicros: extracted.costUsdMicros,
        calls: readPositiveInt(item.calls) ?? 1,
      })
    }
    if (items.length > 0) {
      return summarizeUsageData(items)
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
  const rawModel = readModelName(usageObj) ?? readModelName(parsed)

  if (!hasAnyMetric(extracted)) {
    return null
  }

  const modelUsage: ModelUsageData[] = []
  if (rawModel && harness) {
    modelUsage.push({
      harness,
      rawModel,
      tokensInput: extracted.tokensInput ?? 0,
      tokensOutput: extracted.tokensOutput ?? 0,
      tokensCached: extracted.tokensCached ?? 0,
      costUsdMicros: extracted.costUsdMicros,
      calls: readPositiveInt(usageObj.calls ?? parsed.calls) ?? 1,
    })
  }

  return {
    tokensInput: extracted.tokensInput,
    tokensOutput: extracted.tokensOutput,
    tokensCached: extracted.tokensCached,
    costUsdMicros: extracted.costUsdMicros,
    rawModel,
    modelUsage,
  }
}

async function parseTranscriptFile(
  filePath: string,
  harness: HarnessId,
  fallbackModel: string | null,
): Promise<HarnessUsageData | null> {
  try {
    const info = await lstatOrNull(filePath)
    if (!info || !info.isFile() || info.size > MAX_TRANSCRIPT_BYTES) return null
    const text = await readTextOrNull(filePath)
    if (!text?.trim()) return null

    const state: TranscriptParseState = {
      harness,
      items: [],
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
    return state.items.length > 0 ? summarizeUsageData(state.items) : null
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
      state.items.push({
        harness: state.harness,
        rawModel: model,
        tokensInput: uncachedIn,
        tokensOutput: out,
        tokensCached: cached,
        costUsdMicros: null,
        calls: 1,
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
    state.items.push({
      harness: state.harness,
      rawModel,
      tokensInput: extracted.tokensInput ?? 0,
      tokensOutput: extracted.tokensOutput ?? 0,
      tokensCached: extracted.tokensCached ?? 0,
      costUsdMicros: extracted.costUsdMicros,
      calls: 1,
    })
  }
  return true
}

function handleGenericUsageEvent(obj: Record<string, unknown>, state: TranscriptParseState): void {
  if (obj.type === 'result' || obj.event === 'result') return
  const turnUsage = pickUsageSubobject(obj) ?? obj
  const rawModel = readModelName(obj) ?? readModelName(turnUsage) ?? state.activeModel
  if (!rawModel || rawModel === '<synthetic>') return
  const extracted = readUsageFields(turnUsage, obj)
  if (!hasAnyMetric(extracted)) return
  state.items.push({
    harness: state.harness,
    rawModel,
    tokensInput: extracted.tokensInput ?? 0,
    tokensOutput: extracted.tokensOutput ?? 0,
    tokensCached: extracted.tokensCached ?? 0,
    costUsdMicros: extracted.costUsdMicros,
    calls: 1,
  })
}

function flushTranscriptState(state: TranscriptParseState): void {
  for (const item of state.seenMessageIds.values()) {
    state.items.push({
      harness: state.harness,
      rawModel: item.model,
      tokensInput: item.tokensInput,
      tokensOutput: item.tokensOutput,
      tokensCached: item.tokensCached,
      costUsdMicros: item.costUsdMicros,
      calls: 1,
    })
  }

  if (state.items.length === 0 && state.codexCumulative) {
    const cum = state.codexCumulative
    const uncachedIn = Math.max(0, cum.input - cum.cached)
    if (uncachedIn > 0 || cum.output > 0 || cum.cached > 0) {
      state.items.push({
        harness: state.harness,
        rawModel: cum.model,
        tokensInput: uncachedIn,
        tokensOutput: cum.output,
        tokensCached: cum.cached,
        costUsdMicros: null,
        calls: cum.calls,
      })
    }
  }
}

function summarizeUsageData(items: ModelUsageData[]): HarnessUsageData {
  let tokensInput = 0
  let tokensOutput = 0
  let tokensCached = 0
  let costSum = 0
  let hasAllExplicitCosts = true

  for (const item of items) {
    tokensInput += item.tokensInput
    tokensOutput += item.tokensOutput
    tokensCached += item.tokensCached
    if (item.costUsdMicros !== null) {
      costSum += item.costUsdMicros
    } else {
      hasAllExplicitCosts = false
    }
  }

  return {
    tokensInput,
    tokensOutput,
    tokensCached,
    costUsdMicros: hasAllExplicitCosts ? costSum : null,
    rawModel: items.length === 1 ? items[0]!.rawModel : null,
    modelUsage: items,
  }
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
      usage.cache_read_tokens ??
      usage.cached_input_tokens ??
      usage.cached_tokens ??
      usage.cachedContentTokenCount ??
      usage.cacheRead ??
      cacheObj?.read,
  )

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

function resolveFallbackTranscriptPath(
  harness: HarnessId,
  obj: Record<string, unknown>,
  homeDir: string,
): string | null {
  if (harness !== 'agy') return null
  const conversationId = readConversationId(obj)
  return conversationId ? resolveAgyTranscriptPath(homeDir, conversationId) : null
}

function readConversationId(obj: Record<string, unknown>): string | null {
  for (const key of ['conversation_id', 'conversationId'] as const) {
    const val = obj[key]
    if (typeof val === 'string' && val.trim()) {
      return val.trim()
    }
  }
  return null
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

function readUsdToMicros(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.round(value * USD_MICROS_PER_DOLLAR)
  }
  return null
}
