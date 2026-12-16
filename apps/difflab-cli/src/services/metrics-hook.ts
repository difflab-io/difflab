import { loadDifflabConfig, resolveDifflabPaths } from 'difflab-config'
import { DifflabDb, ModelPricingCatalogModel, type ModelPricingCatalogEntry } from 'difflab-db'
import { lstatOrNull } from 'utils/fsx'

// Constants -------------------------------------------------------------------
/** Microdollars per US dollar (`$1.00 = 1,000,000` micros); integer storage avoids floating-point drift on sub-cent LLM token costs. */
const USD_MICROS_PER_DOLLAR = 1_000_000

/** Harnesses supported by `difflab metrics hook --harness <name>`. */
export const SUPPORTED_HARNESSES = ['agy', 'claude', 'codex', 'opencode', 'pi', 'cursor'] as const

// Types -----------------------------------------------------------------------
/** Supported coding-agent harness identifier. */
export type SupportedHarness = (typeof SUPPORTED_HARNESSES)[number]

/** Extracted token and USD spend fields from a harness hook payload. */
export type ParsedHarnessUsage = {
  tokensInput: number | null
  tokensOutput: number | null
  tokensCached: number | null
  costUsdMicros: number | null
}

// API -------------------------------------------------------------------------
/** Parse usage metadata from a harness JSON hook payload (tolerant of common provider shapes). */
export function parseHarnessUsagePayload(
  raw: string,
  catalogEntries?: readonly ModelPricingCatalogEntry[],
): ParsedHarnessUsage | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>
    const usage = (parsed.usage as Record<string, unknown> | undefined) ?? parsed

    const tokensInput = readNonNegativeInt(
      usage.tokensInput ?? usage.input_tokens ?? usage.prompt_tokens,
    )
    const tokensOutput = readNonNegativeInt(
      usage.tokensOutput ?? usage.output_tokens ?? usage.completion_tokens,
    )
    const tokensCached = readNonNegativeInt(
      usage.tokensCached ?? usage.cache_read_input_tokens ?? usage.cached_tokens,
    )
    const model =
      typeof usage.model === 'string'
        ? usage.model
        : typeof parsed.model === 'string'
          ? parsed.model
          : null
    const explicitCostUsdMicros =
      readNonNegativeInt(usage.costUsdMicros ?? usage.cost_usd_micros) ??
      readUsdToMicros(usage.costUsd ?? usage.cost_usd ?? parsed.total_cost_usd)
    const costUsdMicros =
      explicitCostUsdMicros ??
      (model && (tokensInput !== null || tokensOutput !== null)
        ? ModelPricingCatalogModel.estimateCostUsdMicros({
            model,
            tokensInput: tokensInput ?? 0,
            tokensOutput: tokensOutput ?? 0,
            tokensCached: tokensCached ?? 0,
            catalogEntries,
          })
        : null)

    if (
      tokensInput === null &&
      tokensOutput === null &&
      tokensCached === null &&
      costUsdMicros === null
    ) {
      return null
    }
    return { tokensInput, tokensOutput, tokensCached, costUsdMicros }
  } catch {
    return null
  }
}

/**
 * Fail-open handler for `difflab metrics hook --harness <name> [--flow-run-id <uuid>]`.
 * Always exits cleanly when usage is missing so hooks never block a developer's harness.
 */
export async function runMetricsHook(options: {
  harness: SupportedHarness
  flowRunId?: string
  home?: string
  stdinText?: string
}): Promise<{ attached: boolean; flowRunId: string | null }> {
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
    const usage = parseHarnessUsagePayload(payloadText, pricingCatalog)
    if (!usage) {
      return { attached: false, flowRunId: null }
    }
    const updated = await db.sqliteMetrics?.attachUsage({
      flowRunId: options.flowRunId,
      ...usage,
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
function readNonNegativeInt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.round(value)
  }
  return null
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
