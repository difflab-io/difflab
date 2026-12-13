// Types -----------------------------------------------------------------------
/** Per-1M-token USD pricing rates for a specific LLM model or family. */
export type ModelPricingRate = {
  readonly provider:
    'anthropic' | 'google' | 'openai' | 'deepseek' | 'qwen' | 'moonshot' | 'zhipu' | 'xai'
  readonly family: string
  readonly inputUsdPerMillion: number
  readonly cachedInputUsdPerMillion: number
  readonly outputUsdPerMillion: number
}

// Constants -------------------------------------------------------------------
/** Ordered model pricing matchers (most specific patterns first; USD per 1M tokens). */
export const MODEL_PRICING_RULES: ReadonlyArray<{
  readonly match: RegExp
  readonly rate: ModelPricingRate
}> = [
  // Anthropic Claude
  {
    match:
      /claude[-_\s.]*opus[-_\s.]*(?:4[-._\s]*(?:5|6|7|8)|5(?:[-._\s]*\d+)?)|opus[-_\s.]*(?:4[-._\s]*(?:5|6|7|8)|5(?:[-._\s]*\d+)?)/i,
    rate: {
      provider: 'anthropic',
      family: 'claude-opus-4.5+',
      inputUsdPerMillion: 5.0,
      cachedInputUsdPerMillion: 0.5,
      outputUsdPerMillion: 25.0,
    },
  },
  {
    match: /claude[-_\s.]*(?:3[-._\s]*)?opus|opus[-_\s.]*4\b/i,
    rate: {
      provider: 'anthropic',
      family: 'claude-opus',
      inputUsdPerMillion: 15.0,
      cachedInputUsdPerMillion: 1.5,
      outputUsdPerMillion: 75.0,
    },
  },
  {
    match: /claude[-_\s.]*(?:3[-._\s]*[57][-._\s]*)?sonnet|sonnet[-_\s.]*4/i,
    rate: {
      provider: 'anthropic',
      family: 'claude-sonnet',
      inputUsdPerMillion: 3.0,
      cachedInputUsdPerMillion: 0.3,
      outputUsdPerMillion: 15.0,
    },
  },
  {
    match: /claude[-_\s.]*3[-._\s]*5[-._\s]*haiku/i,
    rate: {
      provider: 'anthropic',
      family: 'claude-3.5-haiku',
      inputUsdPerMillion: 0.8,
      cachedInputUsdPerMillion: 0.08,
      outputUsdPerMillion: 4.0,
    },
  },
  {
    match: /claude[-_\s.]*(?:4[-._\s]*5[-._\s]*)?haiku|haiku/i,
    rate: {
      provider: 'anthropic',
      family: 'claude-haiku',
      inputUsdPerMillion: 1.0,
      cachedInputUsdPerMillion: 0.1,
      outputUsdPerMillion: 5.0,
    },
  },

  // Google Gemini
  {
    match: /gemini[-_\s.]*.*flash[-_\s.]*lite/i,
    rate: {
      provider: 'google',
      family: 'gemini-flash-lite',
      inputUsdPerMillion: 0.1,
      cachedInputUsdPerMillion: 0.025,
      outputUsdPerMillion: 0.4,
    },
  },
  {
    match: /gemini[-_\s.]*.*flash/i,
    rate: {
      provider: 'google',
      family: 'gemini-flash',
      inputUsdPerMillion: 0.3,
      cachedInputUsdPerMillion: 0.075,
      outputUsdPerMillion: 2.5,
    },
  },
  {
    match: /gemini[-_\s.]*(?:3|4)|neon|carbon|argon/i,
    rate: {
      provider: 'google',
      family: 'gemini-pro-frontier',
      inputUsdPerMillion: 2.0,
      cachedInputUsdPerMillion: 0.2,
      outputUsdPerMillion: 12.0,
    },
  },
  {
    match: /gemini[-_\s.]*2\.5[-_\s.]*pro|gemini[-_\s.]*pro/i,
    rate: {
      provider: 'google',
      family: 'gemini-2.5-pro',
      inputUsdPerMillion: 1.25,
      cachedInputUsdPerMillion: 0.3125,
      outputUsdPerMillion: 10.0,
    },
  },

  // OpenAI / Codex
  {
    match: /gpt[-_\s.]*5[-_\s.]*pro|o3[-_\s.]*pro/i,
    rate: {
      provider: 'openai',
      family: 'openai-pro',
      inputUsdPerMillion: 15.0,
      cachedInputUsdPerMillion: 1.5,
      outputUsdPerMillion: 120.0,
    },
  },
  {
    match: /gpt[-_\s.]*5[-_\s.]*mini|o4[-_\s.]*mini|o3[-_\s.]*mini/i,
    rate: {
      provider: 'openai',
      family: 'openai-mini',
      inputUsdPerMillion: 0.25,
      cachedInputUsdPerMillion: 0.025,
      outputUsdPerMillion: 2.0,
    },
  },
  {
    match: /gpt[-_\s.]*6|codex|\bsol\b|\bluna\b/i,
    rate: {
      provider: 'openai',
      family: 'gpt-6-codex',
      inputUsdPerMillion: 2.5,
      cachedInputUsdPerMillion: 0.25,
      outputUsdPerMillion: 15.0,
    },
  },
  {
    match: /gpt[-_\s.]*5|\bo3\b/i,
    rate: {
      provider: 'openai',
      family: 'gpt-5-codex',
      inputUsdPerMillion: 1.25,
      cachedInputUsdPerMillion: 0.125,
      outputUsdPerMillion: 10.0,
    },
  },
  {
    match: /gpt[-_\s.]*4\.1[-_\s.]*mini|gpt[-_\s.]*4o[-_\s.]*mini/i,
    rate: {
      provider: 'openai',
      family: 'gpt-4-mini',
      inputUsdPerMillion: 0.4,
      cachedInputUsdPerMillion: 0.1,
      outputUsdPerMillion: 1.6,
    },
  },
  {
    match: /gpt[-_\s.]*4\.1|gpt[-_\s.]*4o/i,
    rate: {
      provider: 'openai',
      family: 'gpt-4',
      inputUsdPerMillion: 2.0,
      cachedInputUsdPerMillion: 0.5,
      outputUsdPerMillion: 8.0,
    },
  },

  // DeepSeek
  {
    match: /deepseek[-_\s.]*v4[-_\s.]*flash|deepseek[-_\s.]*chat/i,
    rate: {
      provider: 'deepseek',
      family: 'deepseek-flash',
      inputUsdPerMillion: 0.14,
      cachedInputUsdPerMillion: 0.028,
      outputUsdPerMillion: 0.42,
    },
  },
  {
    match: /deepseek/i,
    rate: {
      provider: 'deepseek',
      family: 'deepseek-pro',
      inputUsdPerMillion: 0.55,
      cachedInputUsdPerMillion: 0.14,
      outputUsdPerMillion: 2.19,
    },
  },

  // Alibaba Qwen
  {
    match: /qwen.*flash/i,
    rate: {
      provider: 'qwen',
      family: 'qwen-flash',
      inputUsdPerMillion: 0.1,
      cachedInputUsdPerMillion: 0.025,
      outputUsdPerMillion: 0.4,
    },
  },
  {
    match: /qwen.*(?:max|pro)/i,
    rate: {
      provider: 'qwen',
      family: 'qwen-max',
      inputUsdPerMillion: 1.6,
      cachedInputUsdPerMillion: 0.32,
      outputUsdPerMillion: 6.4,
    },
  },
  {
    match: /qwen/i,
    rate: {
      provider: 'qwen',
      family: 'qwen-plus',
      inputUsdPerMillion: 0.4,
      cachedInputUsdPerMillion: 0.1,
      outputUsdPerMillion: 1.2,
    },
  },

  // Moonshot Kimi (k2 / k3)
  {
    match: /kimi|\bk[23](?:[-_\s.]\w+)?\b/i,
    rate: {
      provider: 'moonshot',
      family: 'kimi',
      inputUsdPerMillion: 0.6,
      cachedInputUsdPerMillion: 0.15,
      outputUsdPerMillion: 2.5,
    },
  },

  // Zhipu GLM
  {
    match: /glm/i,
    rate: {
      provider: 'zhipu',
      family: 'glm',
      inputUsdPerMillion: 0.6,
      cachedInputUsdPerMillion: 0.11,
      outputUsdPerMillion: 2.2,
    },
  },

  // xAI Grok
  {
    match: /grok[-_\s.]*code|grok[-_\s.]*fast|grok[-_\s.]*mini/i,
    rate: {
      provider: 'xai',
      family: 'grok-code',
      inputUsdPerMillion: 0.2,
      cachedInputUsdPerMillion: 0.02,
      outputUsdPerMillion: 1.5,
    },
  },
  {
    match: /grok/i,
    rate: {
      provider: 'xai',
      family: 'grok',
      inputUsdPerMillion: 3.0,
      cachedInputUsdPerMillion: 0.75,
      outputUsdPerMillion: 15.0,
    },
  },
]

// API -------------------------------------------------------------------------
/** Resolve published per-1M-token USD pricing for a model string, or `null` when unrecognized. */
export function resolveModelPricing(model: string | null | undefined): ModelPricingRate | null {
  if (!model) return null
  const trimmed = model.trim()
  if (!trimmed) return null
  for (const rule of MODEL_PRICING_RULES) {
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
}): number | null {
  const rate = resolveModelPricing(input.model)
  if (!rate) return null
  const cached = input.tokensCached ?? 0
  const micros =
    input.tokensInput * rate.inputUsdPerMillion +
    cached * rate.cachedInputUsdPerMillion +
    input.tokensOutput * rate.outputUsdPerMillion
  return Math.max(0, Math.round(micros))
}
