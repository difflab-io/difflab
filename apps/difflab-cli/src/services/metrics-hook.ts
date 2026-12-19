import { mkdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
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
import { lstatOrNull, readTextOrNull } from 'utils/fsx'

// Constants -------------------------------------------------------------------
export { SUPPORTED_HARNESSES }
const HOOK_USAGE_FILENAME = 'hook-usage.json'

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
  homeDir?: string
  catalogEntries?: readonly ModelPricingCatalogEntry[]
}

/** Options for running the fail-open `difflab metrics hook` handler. */
export type RunMetricsHookOptions = {
  harness: SupportedHarness | string
  flowRunId?: string
  jobDir?: string
  home?: string
  env?: NodeJS.ProcessEnv
  stdinText?: string
}

/** Per-model usage snapshot written to `<DIFFLAB_JOB_DIR>/hook-usage.json` for orchestrated runner jobs. */
export type JobHookUsageSnapshot = {
  harness: SupportedHarness
  updatedAt: string
  tokensInput?: number
  tokensOutput?: number
  tokensCached?: number
  costUsdMicros?: number
  modelUsage: Array<{
    harness: SupportedHarness
    model: string
    tokensInput: number
    tokensOutput: number
    tokensCached: number
    costUsdMicros: number
    turns: number
  }>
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
    homeDir: options.homeDir,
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

  const env = options.env ?? process.env
  const payloadText = options.stdinText !== undefined ? options.stdinText : await readStdinIfPiped()
  if (!payloadText.trim()) {
    return { attached: false, flowRunId: null }
  }

  const rawUsage = await extractRawHarnessUsage({
    raw: payloadText,
    harness,
    homeDir: env.HOME,
  }).catch(() => null)
  if (!rawUsage) {
    return { attached: false, flowRunId: null }
  }

  const jobDir = options.jobDir?.trim() || env.DIFFLAB_JOB_DIR?.trim() || undefined
  if (jobDir) {
    await persistJobHookUsage(jobDir, harness, rawUsage).catch(() => {})
  }

  const flowRunId = options.flowRunId?.trim() || env.DIFFLAB_FLOW_RUN_ID?.trim() || undefined
  const paths = options.home
    ? loadDifflabConfig({ root: options.home, env }).paths
    : resolveDifflabPaths(undefined, env)
  const dbFile = await lstatOrNull(paths.database)
  if (!dbFile) {
    return { attached: false, flowRunId: null }
  }

  let db: DifflabDb | null = null
  try {
    db = await DifflabDb.open({ mode: 'local', stateDir: paths.root })
    const pricingCatalog = await db.catalog.listModelPricing()
    const usage = toDifflabFlowUsage(rawUsage, pricingCatalog)
    if (!usage) {
      return { attached: false, flowRunId: null }
    }
    const updated = await db.sqliteMetrics?.attachUsage({
      flowRunId,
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

async function persistJobHookUsage(
  jobDir: string,
  harness: SupportedHarness,
  rawUsage: HarnessUsageData,
): Promise<void> {
  const normalized = toDifflabFlowUsage(rawUsage)
  if (!normalized) return

  const targetPath = join(jobDir, HOOK_USAGE_FILENAME)
  const existingText = await readTextOrNull(targetPath)
  let preserved: JobHookUsageSnapshot['modelUsage'] = []
  if (existingText) {
    try {
      const parsed = JSON.parse(existingText) as Partial<JobHookUsageSnapshot>
      if (Array.isArray(parsed.modelUsage)) {
        preserved = parsed.modelUsage.filter((row) => row.harness !== harness)
      }
    } catch {
      preserved = []
    }
  }

  const incoming: JobHookUsageSnapshot['modelUsage'] = normalized.modelUsage.map((row) => ({
    harness: normalizeHarnessId(row.harness ?? harness) ?? harness,
    model: row.model,
    tokensInput: row.tokensInput ?? 0,
    tokensOutput: row.tokensOutput ?? 0,
    tokensCached: row.tokensCached ?? 0,
    costUsdMicros: row.costUsdMicros ?? 0,
    turns: row.calls ?? 1,
  }))
  const merged = [...preserved, ...incoming]
  const tokensInput =
    merged.length > 0
      ? merged.reduce((sum, row) => sum + row.tokensInput, 0)
      : (normalized.tokensInput ?? undefined)
  const tokensOutput =
    merged.length > 0
      ? merged.reduce((sum, row) => sum + row.tokensOutput, 0)
      : (normalized.tokensOutput ?? undefined)
  const tokensCached =
    merged.length > 0
      ? merged.reduce((sum, row) => sum + row.tokensCached, 0)
      : (normalized.tokensCached ?? undefined)
  const costUsdMicros =
    merged.length > 0
      ? merged.reduce((sum, row) => sum + row.costUsdMicros, 0)
      : (normalized.costUsdMicros ?? undefined)

  const snapshot: JobHookUsageSnapshot = {
    harness,
    updatedAt: new Date().toISOString(),
    ...(tokensInput !== undefined ? { tokensInput } : {}),
    ...(tokensOutput !== undefined ? { tokensOutput } : {}),
    ...(tokensCached !== undefined ? { tokensCached } : {}),
    ...(costUsdMicros !== undefined ? { costUsdMicros } : {}),
    modelUsage: merged,
  }

  await mkdir(jobDir, { recursive: true })
  const tempPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`
  await writeFile(tempPath, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8')
  await rename(tempPath, targetPath)
}

async function readStdinIfPiped(): Promise<string> {
  if (process.stdin.isTTY) return ''
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}
