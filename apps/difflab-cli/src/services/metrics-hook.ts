import {
  extractRawHarnessUsage,
  normalizeHarnessId,
  parseRawHarnessUsagePayload,
  SUPPORTED_HARNESSES,
  type HarnessId,
  type HarnessUsageData,
} from 'diffagent-agent-gateway'
import { loadDifflabConfig, resolveDifflabPaths } from 'difflab-config'
import {
  DifflabDb,
  FlowRunModelUsageModel,
  ModelPricingCatalogModel,
  type FlowRunModelUsageInput,
  type ModelPricingCatalogEntry,
} from 'difflab-db'
import { lstatOrNull } from 'utils/fsx'

// Constants -------------------------------------------------------------------
export { SUPPORTED_HARNESSES }

// Types -----------------------------------------------------------------------
/** Supported canonical coding-agent harness identifier. */
export type SupportedHarness = HarnessId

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
export { normalizeHarnessId }

/** Parse usage metadata from a harness JSON hook payload and apply Difflab pricing estimates. */
export function parseHarnessUsagePayload(
  raw: string,
  catalogEntries?: readonly ModelPricingCatalogEntry[],
  harness?: SupportedHarness,
): ParsedHarnessUsage | null {
  const parsed = parseRawHarnessUsagePayload(raw, harness)
  if (!parsed) return null
  return toDifflabFlowUsage(parsed, catalogEntries)
}

/**
 * Extract aggregate and per-model usage metadata from a harness hook stdin payload and optional
 * JSONL transcript, normalizing model names and estimating missing USD costs from the catalog.
 */
export async function extractHarnessUsage(
  options: ExtractHarnessUsageOptions,
): Promise<ParsedHarnessUsage | null> {
  const parsed = await extractRawHarnessUsage({
    raw: options.raw,
    harness: options.harness,
  })
  if (!parsed) return null
  return toDifflabFlowUsage(parsed, options.catalogEntries)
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
/** Bridge harness-agnostic `HarnessUsageData` to Difflab's model-name normalization and SQLite pricing catalog. */
function toDifflabFlowUsage(
  raw: HarnessUsageData,
  catalogEntries?: readonly ModelPricingCatalogEntry[],
): ParsedHarnessUsage | null {
  if (raw.modelUsage.length > 0) {
    const buckets = new Map<string, ModelBucket>()
    for (const item of raw.modelUsage) {
      const model = FlowRunModelUsageModel.shortModelName(item.rawModel)
      if (!model) continue
      const costUsdMicros =
        item.costUsdMicros ??
        ModelPricingCatalogModel.estimateCostUsdMicros({
          model,
          tokensInput: item.tokensInput,
          tokensOutput: item.tokensOutput,
          tokensCached: item.tokensCached,
          catalogEntries,
        }) ??
        0
      const key = `${item.harness ?? ''}::${model}`
      const existing = buckets.get(key)
      if (existing) {
        existing.tokensInput += item.tokensInput
        existing.tokensOutput += item.tokensOutput
        existing.tokensCached += item.tokensCached
        existing.costUsdMicros += costUsdMicros
        existing.calls += item.calls
      } else {
        buckets.set(key, {
          harness: item.harness,
          model,
          tokensInput: item.tokensInput,
          tokensOutput: item.tokensOutput,
          tokensCached: item.tokensCached,
          costUsdMicros,
          calls: item.calls,
        })
      }
    }
    if (buckets.size > 0) {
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
  }

  const costUsdMicros =
    raw.costUsdMicros ??
    (raw.rawModel && (raw.tokensInput !== null || raw.tokensOutput !== null)
      ? ModelPricingCatalogModel.estimateCostUsdMicros({
          model: FlowRunModelUsageModel.shortModelName(raw.rawModel),
          tokensInput: raw.tokensInput ?? 0,
          tokensOutput: raw.tokensOutput ?? 0,
          tokensCached: raw.tokensCached ?? 0,
          catalogEntries,
        })
      : null)

  if (
    raw.tokensInput === null &&
    raw.tokensOutput === null &&
    raw.tokensCached === null &&
    costUsdMicros === null
  ) {
    return null
  }

  return {
    tokensInput: raw.tokensInput,
    tokensOutput: raw.tokensOutput,
    tokensCached: raw.tokensCached,
    costUsdMicros,
    modelUsage: [],
  }
}

async function readStdinIfPiped(): Promise<string> {
  if (process.stdin.isTTY) return ''
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}
