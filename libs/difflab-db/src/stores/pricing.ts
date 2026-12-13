import { DEFAULT_MODEL_PRICING_SEEDS, type ModelPricingCatalogEntry } from '../schema/catalog.js'

// Types -----------------------------------------------------------------------
/** Per-1M-token USD pricing rates for a specific LLM model or family. */
export type ModelPricingRate = {
  readonly provider: string
  readonly family: string
  readonly inputUsdPerMillion: number
  readonly cachedInputUsdPerMillion: number
  readonly outputUsdPerMillion: number
}

// Constants -------------------------------------------------------------------
const DEFAULT_COMPILED_RULES = compileRules(
  DEFAULT_MODEL_PRICING_SEEDS.map((row) => ({
    family: row.family,
    provider: row.provider,
    matchPattern: row.matchPattern,
    priority: row.priority,
    inputUsdPerMillion: row.inputUsdPerMillion,
    cachedInputUsdPerMillion: row.cachedInputUsdPerMillion,
    outputUsdPerMillion: row.outputUsdPerMillion,
    iconUrl: row.iconUrl,
  })),
)

// API -------------------------------------------------------------------------
/**
 * Resolve published per-1M-token USD pricing for a model string using DB-seeded
 * `model_pricing_catalog` rows (falling back to default seeds when called offline without a DB).
 */
export function resolveModelPricing(
  model: string | null | undefined,
  catalogEntries?: readonly ModelPricingCatalogEntry[],
): ModelPricingRate | null {
  if (!model) return null
  const trimmed = model.trim()
  if (!trimmed) return null
  const rules = catalogEntries ? compileRules(catalogEntries) : DEFAULT_COMPILED_RULES
  for (const rule of rules) {
    if (rule.match.test(trimmed)) {
      return rule.rate
    }
  }
  return null
}

/**
 * Estimate spend in integer USD micros (`1 USD = 1_000_000`) from exact token counts and model ID.
 * Returns `null` when the model is unrecognized so unknown rates are never silently fabricated.
 */
export function estimateModelCostUsdMicros(input: {
  model: string | null | undefined
  tokensInput: number
  tokensOutput: number
  tokensCached?: number
  catalogEntries?: readonly ModelPricingCatalogEntry[]
}): number | null {
  const rate = resolveModelPricing(input.model, input.catalogEntries)
  if (!rate) return null
  const cached = input.tokensCached ?? 0
  const micros =
    input.tokensInput * rate.inputUsdPerMillion +
    cached * rate.cachedInputUsdPerMillion +
    input.tokensOutput * rate.outputUsdPerMillion
  return Math.max(0, Math.round(micros))
}

// Helpers ---------------------------------------------------------------------
function compileRules(
  entries: readonly ModelPricingCatalogEntry[],
): Array<{ match: RegExp; rate: ModelPricingRate }> {
  const sorted = [...entries].sort((a, b) => a.priority - b.priority)
  const compiled: Array<{ match: RegExp; rate: ModelPricingRate }> = []
  for (const entry of sorted) {
    try {
      compiled.push({
        match: new RegExp(entry.matchPattern, 'i'),
        rate: {
          provider: entry.provider,
          family: entry.family,
          inputUsdPerMillion: entry.inputUsdPerMillion,
          cachedInputUsdPerMillion: entry.cachedInputUsdPerMillion,
          outputUsdPerMillion: entry.outputUsdPerMillion,
        },
      })
    } catch {
      // Skip malformed regex patterns safely.
    }
  }
  return compiled
}
