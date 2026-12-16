import { defineModel } from 'utils/model'
import { z } from 'zod'
import { botPrincipalKindSchema } from './attribution.js'
import { isoTimestampSchema } from './common.js'

// Constants -------------------------------------------------------------------
const SEED_TIMESTAMP = '2026-01-01T00:00:00.000Z'

/** Zod schema for `agent_catalog` rows (seeded managed agents and system bots). */
export const agentCatalogRowSchema = z.strictObject({
  slug: z.string().trim().min(1),
  displayName: z.string().trim().min(1),
  kind: botPrincipalKindSchema.default('managed_agent'),
  aliasesJson: z.string().default('[]'),
  color: z.string().trim().min(1).default('#94a3b8'),
  iconUrl: z.string().trim().min(1).nullable().default(null),
  updatedAt: isoTimestampSchema,
})

/** Zod schema for `harness_catalog` rows (seeded coding agent harnesses). */
export const harnessCatalogRowSchema = z.strictObject({
  slug: z.string().trim().min(1),
  displayName: z.string().trim().min(1),
  aliasesJson: z.string().default('[]'),
  color: z.string().trim().min(1).default('#94a3b8'),
  iconUrl: z.string().trim().min(1).nullable().default(null),
  updatedAt: isoTimestampSchema,
})

/** Zod schema for `model_pricing_catalog` rows (seeded USD-per-1M-token pricing matchers). */
export const modelPricingCatalogRowSchema = z.strictObject({
  family: z.string().trim().min(1),
  provider: z.string().trim().min(1),
  matchPattern: z.string().trim().min(1),
  priority: z.number().int().nonnegative().default(100),
  inputUsdPerMillion: z.number().nonnegative(),
  cachedInputUsdPerMillion: z.number().nonnegative(),
  outputUsdPerMillion: z.number().nonnegative(),
  iconUrl: z.string().trim().min(1).nullable().default(null),
  updatedAt: isoTimestampSchema,
})

/** Hydrated agent catalog entry with parsed `aliases` array. */
export const agentCatalogEntrySchema = z.strictObject({
  slug: z.string().trim().min(1),
  displayName: z.string().trim().min(1),
  kind: botPrincipalKindSchema,
  aliases: z.array(z.string().min(1)),
  color: z.string().trim().min(1),
  iconUrl: z.string().trim().min(1).nullable(),
})

/** Hydrated harness catalog entry with parsed `aliases` array. */
export const harnessCatalogEntrySchema = z.strictObject({
  slug: z.string().trim().min(1),
  displayName: z.string().trim().min(1),
  aliases: z.array(z.string().min(1)),
  color: z.string().trim().min(1),
  iconUrl: z.string().trim().min(1).nullable(),
})

/** Hydrated model pricing catalog entry. */
export const modelPricingCatalogEntrySchema = z.strictObject({
  family: z.string().trim().min(1),
  provider: z.string().trim().min(1),
  matchPattern: z.string().trim().min(1),
  priority: z.number().int().nonnegative(),
  inputUsdPerMillion: z.number().nonnegative(),
  cachedInputUsdPerMillion: z.number().nonnegative(),
  outputUsdPerMillion: z.number().nonnegative(),
  iconUrl: z.string().trim().min(1).nullable(),
})

// Types -----------------------------------------------------------------------
/** Persisted `agent_catalog` table row mapped via Kysely `CamelCasePlugin`. */
export type AgentCatalogRow = z.infer<typeof agentCatalogRowSchema>

/** Persisted `harness_catalog` table row mapped via Kysely `CamelCasePlugin`. */
export type HarnessCatalogRow = z.infer<typeof harnessCatalogRowSchema>

/** Persisted `model_pricing_catalog` table row mapped via Kysely `CamelCasePlugin`. */
export type ModelPricingCatalogRow = z.infer<typeof modelPricingCatalogRowSchema>

/** Hydrated agent catalog record returned by `db.catalog`. */
export type AgentCatalogEntry = z.infer<typeof agentCatalogEntrySchema>

/** Hydrated harness catalog record returned by `db.catalog`. */
export type HarnessCatalogEntry = z.infer<typeof harnessCatalogEntrySchema>

/** Hydrated model pricing catalog record returned by `db.catalog`. */
export type ModelPricingCatalogEntry = z.infer<typeof modelPricingCatalogEntrySchema>

/** Per-1M-token USD pricing rates for a specific LLM model or family. */
export type ModelPricingRate = {
  readonly provider: string
  readonly family: string
  readonly inputUsdPerMillion: number
  readonly cachedInputUsdPerMillion: number
  readonly outputUsdPerMillion: number
}

/** Combined catalog snapshot returned by `db.catalog.getSnapshot()`. */
export type MetricsCatalogSnapshot = {
  agents: AgentCatalogEntry[]
  harnesses: HarnessCatalogEntry[]
  modelPricing: ModelPricingCatalogEntry[]
}

// API -------------------------------------------------------------------------
/** Model definition for `agent_catalog` rows and entry mapping. */
export const AgentCatalogModel = defineModel({
  schema: agentCatalogRowSchema,
  methods: {
    /** Parse a serialized `aliasesJson` column into a clean string array. */
    parseAliases: parseAliasesJson,
    /** Hydrate a DB `AgentCatalogRow` into an `AgentCatalogEntry`. */
    toEntry(row: AgentCatalogRow): AgentCatalogEntry {
      return {
        slug: row.slug,
        displayName: row.displayName,
        kind: row.kind,
        aliases: parseAliasesJson(row.aliasesJson),
        color: row.color,
        iconUrl: row.iconUrl ?? null,
      }
    },
    /** Serialize an `AgentCatalogEntry` into a persistable `AgentCatalogRow`. */
    toRow(entry: AgentCatalogEntry, updatedAt: string): AgentCatalogRow {
      return {
        slug: entry.slug,
        displayName: entry.displayName,
        kind: entry.kind,
        aliasesJson: JSON.stringify(entry.aliases),
        color: entry.color,
        iconUrl: entry.iconUrl,
        updatedAt,
      }
    },
  },
})

/** Model definition for `harness_catalog` rows and entry mapping. */
export const HarnessCatalogModel = defineModel({
  schema: harnessCatalogRowSchema,
  methods: {
    /** Parse a serialized `aliasesJson` column into a clean string array. */
    parseAliases: parseAliasesJson,
    /** Hydrate a DB `HarnessCatalogRow` into a `HarnessCatalogEntry`. */
    toEntry(row: HarnessCatalogRow): HarnessCatalogEntry {
      return {
        slug: row.slug,
        displayName: row.displayName,
        aliases: parseAliasesJson(row.aliasesJson),
        color: row.color,
        iconUrl: row.iconUrl ?? null,
      }
    },
    /** Serialize a `HarnessCatalogEntry` into a persistable `HarnessCatalogRow`. */
    toRow(entry: HarnessCatalogEntry, updatedAt: string): HarnessCatalogRow {
      return {
        slug: entry.slug,
        displayName: entry.displayName,
        aliasesJson: JSON.stringify(entry.aliases),
        color: entry.color,
        iconUrl: entry.iconUrl,
        updatedAt,
      }
    },
  },
})

/** Model definition for `model_pricing_catalog` rows, entry mapping, and token cost estimation. */
export const ModelPricingCatalogModel = defineModel({
  schema: modelPricingCatalogRowSchema,
  methods: {
    /** Hydrate a DB `ModelPricingCatalogRow` into a `ModelPricingCatalogEntry`. */
    toEntry(row: ModelPricingCatalogRow): ModelPricingCatalogEntry {
      return {
        family: row.family,
        provider: row.provider,
        matchPattern: row.matchPattern,
        priority: row.priority,
        inputUsdPerMillion: row.inputUsdPerMillion,
        cachedInputUsdPerMillion: row.cachedInputUsdPerMillion,
        outputUsdPerMillion: row.outputUsdPerMillion,
        iconUrl: row.iconUrl ?? null,
      }
    },
    /** Serialize a `ModelPricingCatalogEntry` into a persistable `ModelPricingCatalogRow`. */
    toRow(entry: ModelPricingCatalogEntry, updatedAt: string): ModelPricingCatalogRow {
      return {
        family: entry.family,
        provider: entry.provider,
        matchPattern: entry.matchPattern,
        priority: entry.priority,
        inputUsdPerMillion: entry.inputUsdPerMillion,
        cachedInputUsdPerMillion: entry.cachedInputUsdPerMillion,
        outputUsdPerMillion: entry.outputUsdPerMillion,
        iconUrl: entry.iconUrl,
        updatedAt,
      }
    },
    /**
     * Resolve published per-1M-token USD pricing for a model string using DB-seeded
     * `model_pricing_catalog` entries (falling back to default seeds when called offline).
     */
    resolveRate(
      model: string | null | undefined,
      catalogEntries?: readonly ModelPricingCatalogEntry[],
    ): ModelPricingRate | null {
      if (!model) return null
      const trimmed = model.trim()
      if (!trimmed) return null
      const rules = catalogEntries ? compilePricingRules(catalogEntries) : getDefaultPricingRules()
      for (const rule of rules) {
        if (rule.match.test(trimmed)) return rule.rate
      }
      return null
    },
    /**
     * Estimate spend in integer USD micros (`1 USD = 1_000_000`) from exact token counts and model ID.
     * Returns `null` when the model is unrecognized so unknown rates are never silently fabricated.
     */
    estimateCostUsdMicros(input: {
      model: string | null | undefined
      tokensInput: number
      tokensOutput: number
      tokensCached?: number
      catalogEntries?: readonly ModelPricingCatalogEntry[]
    }): number | null {
      const rate = ModelPricingCatalogModel.resolveRate(input.model, input.catalogEntries)
      if (!rate) return null
      const cached = input.tokensCached ?? 0
      const micros =
        input.tokensInput * rate.inputUsdPerMillion +
        cached * rate.cachedInputUsdPerMillion +
        input.tokensOutput * rate.outputUsdPerMillion
      return Math.max(0, Math.round(micros))
    },
  },
})

/** Default seed rows inserted into `agent_catalog` on migration. */
export const DEFAULT_AGENT_CATALOG_SEEDS: readonly AgentCatalogRow[] = [
  {
    slug: 'difflab-io',
    displayName: 'Difflab Bot',
    kind: 'system_bot',
    aliasesJson: JSON.stringify(['difflab-bot', 'diffbot', 'difflab']),
    color: '#94a3b8',
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    slug: 'grok-build',
    displayName: 'Grok Build',
    kind: 'managed_agent',
    aliasesJson: JSON.stringify(['grokbuild', 'grok']),
    color: '#fb923c',
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    slug: 'claude-code',
    displayName: 'Claude Code',
    kind: 'managed_agent',
    aliasesJson: JSON.stringify(['claude', 'claude-remote']),
    color: '#f59e0b',
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    slug: 'antigravity',
    displayName: 'Antigravity',
    kind: 'managed_agent',
    aliasesJson: JSON.stringify(['agy', 'jules']),
    color: '#38bdf8',
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    slug: 'codex',
    displayName: 'Codex',
    kind: 'managed_agent',
    aliasesJson: JSON.stringify(['openai-codex', 'codex-cloud', 'gpt']),
    color: '#2dd4bf',
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    slug: 'cursor',
    displayName: 'Cursor',
    kind: 'managed_agent',
    aliasesJson: JSON.stringify(['cursor-remote', 'cursor-agent']),
    color: '#a78bfa',
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    slug: 'copilot',
    displayName: 'Copilot',
    kind: 'managed_agent',
    aliasesJson: JSON.stringify(['github-copilot', 'copilot-workspace']),
    color: '#818cf8',
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    slug: 'devin',
    displayName: 'Devin',
    kind: 'managed_agent',
    aliasesJson: '[]',
    color: '#e879f9',
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
]

/** Default seed rows inserted into `harness_catalog` on migration. */
export const DEFAULT_HARNESS_CATALOG_SEEDS: readonly HarnessCatalogRow[] = [
  {
    slug: 'agy',
    displayName: 'Agy',
    aliasesJson: JSON.stringify(['antigravity', 'antigravity-cli', 'agy-cli', 'jules']),
    color: '#38bdf8',
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    slug: 'claude-code',
    displayName: 'Claude Code',
    aliasesJson: JSON.stringify(['claude', 'claude_code', 'claude-remote', 'claudecode']),
    color: '#f59e0b',
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    slug: 'codex',
    displayName: 'Codex',
    aliasesJson: JSON.stringify(['openai-codex', 'codex-cli', 'gpt']),
    color: '#2dd4bf',
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    slug: 'cursor',
    displayName: 'Cursor',
    aliasesJson: JSON.stringify(['cursor-agent', 'cursor-remote', 'cursor-cli']),
    color: '#a78bfa',
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    slug: 'opencode',
    displayName: 'OpenCode',
    aliasesJson: JSON.stringify(['open-code']),
    color: '#f472b6',
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    slug: 'pi',
    displayName: 'Pi',
    aliasesJson: JSON.stringify(['diffpi', 'pi-coding-agent']),
    color: '#e879f9',
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    slug: 'gemini-cli',
    displayName: 'Gemini CLI',
    aliasesJson: JSON.stringify(['gemini', 'gemini_cli']),
    color: '#22d3ee',
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    slug: 'grok-build',
    displayName: 'Grok Build',
    aliasesJson: JSON.stringify(['grokbuild', 'grok']),
    color: '#fb923c',
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    slug: 'copilot',
    displayName: 'Copilot',
    aliasesJson: JSON.stringify(['github-copilot', 'copilot-cli', 'copilot-workspace']),
    color: '#818cf8',
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    slug: 'aider',
    displayName: 'Aider',
    aliasesJson: '[]',
    color: '#34d399',
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    slug: 'windsurf',
    displayName: 'Windsurf',
    aliasesJson: JSON.stringify(['codeium']),
    color: '#60a5fa',
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    slug: 'cline',
    displayName: 'Cline',
    aliasesJson: '[]',
    color: '#c084fc',
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    slug: 'roo',
    displayName: 'Roo Code',
    aliasesJson: JSON.stringify(['roo-code', 'roocode']),
    color: '#fb7185',
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    slug: 'amp',
    displayName: 'Amp',
    aliasesJson: JSON.stringify(['ampcode']),
    color: '#facc15',
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    slug: 'goose',
    displayName: 'Goose',
    aliasesJson: '[]',
    color: '#a3e635',
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    slug: 'devin',
    displayName: 'Devin',
    aliasesJson: '[]',
    color: '#e879f9',
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    slug: 'difflab',
    displayName: 'Difflab',
    aliasesJson: JSON.stringify(['difflab-io']),
    color: '#94a3b8',
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
]

/** Default seed rows inserted into `model_pricing_catalog` on migration (ordered by `priority`). */
export const DEFAULT_MODEL_PRICING_SEEDS: readonly ModelPricingCatalogRow[] = [
  // Anthropic Claude
  {
    family: 'claude-opus-4.5+',
    provider: 'anthropic',
    matchPattern:
      'claude[-_\\s.]*opus[-_\\s.]*(?:4[-._\\s]*(?:5|6|7|8)|5(?:[-._\\s]*\\d+)?)|opus[-_\\s.]*(?:4[-._\\s]*(?:5|6|7|8)|5(?:[-._\\s]*\\d+)?)',
    priority: 10,
    inputUsdPerMillion: 5.0,
    cachedInputUsdPerMillion: 0.5,
    outputUsdPerMillion: 25.0,
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    family: 'claude-opus',
    provider: 'anthropic',
    matchPattern: 'claude[-_\\s.]*(?:3[-._\\s]*)?opus|opus[-_\\s.]*4\\b',
    priority: 20,
    inputUsdPerMillion: 15.0,
    cachedInputUsdPerMillion: 1.5,
    outputUsdPerMillion: 75.0,
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    family: 'claude-sonnet',
    provider: 'anthropic',
    matchPattern: 'claude[-_\\s.]*(?:3[-._\\s]*[57][-._\\s]*)?sonnet|sonnet[-_\\s.]*4',
    priority: 30,
    inputUsdPerMillion: 3.0,
    cachedInputUsdPerMillion: 0.3,
    outputUsdPerMillion: 15.0,
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    family: 'claude-3.5-haiku',
    provider: 'anthropic',
    matchPattern: 'claude[-_\\s.]*3[-._\\s]*5[-._\\s]*haiku',
    priority: 40,
    inputUsdPerMillion: 0.8,
    cachedInputUsdPerMillion: 0.08,
    outputUsdPerMillion: 4.0,
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    family: 'claude-haiku',
    provider: 'anthropic',
    matchPattern: 'claude[-_\\s.]*(?:4[-._\\s]*5[-._\\s]*)?haiku|haiku',
    priority: 50,
    inputUsdPerMillion: 1.0,
    cachedInputUsdPerMillion: 0.1,
    outputUsdPerMillion: 5.0,
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  // Google Gemini
  {
    family: 'gemini-flash-lite',
    provider: 'google',
    matchPattern: 'gemini[-_\\s.]*.*flash[-_\\s.]*lite',
    priority: 60,
    inputUsdPerMillion: 0.1,
    cachedInputUsdPerMillion: 0.025,
    outputUsdPerMillion: 0.4,
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    family: 'gemini-flash',
    provider: 'google',
    matchPattern: 'gemini[-_\\s.]*.*flash',
    priority: 70,
    inputUsdPerMillion: 0.3,
    cachedInputUsdPerMillion: 0.075,
    outputUsdPerMillion: 2.5,
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    family: 'gemini-pro-frontier',
    provider: 'google',
    matchPattern: 'gemini[-_\\s.]*(?:3|4)|neon|carbon|argon',
    priority: 80,
    inputUsdPerMillion: 2.0,
    cachedInputUsdPerMillion: 0.2,
    outputUsdPerMillion: 12.0,
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    family: 'gemini-2.5-pro',
    provider: 'google',
    matchPattern: 'gemini[-_\\s.]*2\\.5[-_\\s.]*pro|gemini[-_\\s.]*pro',
    priority: 90,
    inputUsdPerMillion: 1.25,
    cachedInputUsdPerMillion: 0.3125,
    outputUsdPerMillion: 10.0,
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  // OpenAI / Codex
  {
    family: 'openai-pro',
    provider: 'openai',
    matchPattern: 'gpt[-_\\s.]*5[-_\\s.]*pro|o3[-_\\s.]*pro',
    priority: 100,
    inputUsdPerMillion: 15.0,
    cachedInputUsdPerMillion: 1.5,
    outputUsdPerMillion: 120.0,
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    family: 'openai-mini',
    provider: 'openai',
    matchPattern: 'gpt[-_\\s.]*5[-_\\s.]*mini|o4[-_\\s.]*mini|o3[-_\\s.]*mini',
    priority: 110,
    inputUsdPerMillion: 0.25,
    cachedInputUsdPerMillion: 0.025,
    outputUsdPerMillion: 2.0,
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    family: 'gpt-6-codex',
    provider: 'openai',
    matchPattern: 'gpt[-_\\s.]*6|codex|\\bsol\\b|\\bluna\\b',
    priority: 120,
    inputUsdPerMillion: 2.5,
    cachedInputUsdPerMillion: 0.25,
    outputUsdPerMillion: 15.0,
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    family: 'gpt-5-codex',
    provider: 'openai',
    matchPattern: 'gpt[-_\\s.]*5|\\bo3\\b',
    priority: 130,
    inputUsdPerMillion: 1.25,
    cachedInputUsdPerMillion: 0.125,
    outputUsdPerMillion: 10.0,
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    family: 'gpt-4-mini',
    provider: 'openai',
    matchPattern: 'gpt[-_\\s.]*4\\.1[-_\\s.]*mini|gpt[-_\\s.]*4o[-_\\s.]*mini',
    priority: 140,
    inputUsdPerMillion: 0.4,
    cachedInputUsdPerMillion: 0.1,
    outputUsdPerMillion: 1.6,
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    family: 'gpt-4',
    provider: 'openai',
    matchPattern: 'gpt[-_\\s.]*4\\.1|gpt[-_\\s.]*4o',
    priority: 150,
    inputUsdPerMillion: 2.0,
    cachedInputUsdPerMillion: 0.5,
    outputUsdPerMillion: 8.0,
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  // DeepSeek
  {
    family: 'deepseek-flash',
    provider: 'deepseek',
    matchPattern: 'deepseek[-_\\s.]*v4[-_\\s.]*flash|deepseek[-_\\s.]*chat',
    priority: 160,
    inputUsdPerMillion: 0.14,
    cachedInputUsdPerMillion: 0.028,
    outputUsdPerMillion: 0.42,
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    family: 'deepseek-pro',
    provider: 'deepseek',
    matchPattern: 'deepseek',
    priority: 170,
    inputUsdPerMillion: 0.55,
    cachedInputUsdPerMillion: 0.14,
    outputUsdPerMillion: 2.19,
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  // Alibaba Qwen
  {
    family: 'qwen-flash',
    provider: 'qwen',
    matchPattern: 'qwen.*flash',
    priority: 180,
    inputUsdPerMillion: 0.1,
    cachedInputUsdPerMillion: 0.025,
    outputUsdPerMillion: 0.4,
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    family: 'qwen-max',
    provider: 'qwen',
    matchPattern: 'qwen.*(?:max|pro)',
    priority: 190,
    inputUsdPerMillion: 1.6,
    cachedInputUsdPerMillion: 0.32,
    outputUsdPerMillion: 6.4,
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    family: 'qwen-plus',
    provider: 'qwen',
    matchPattern: 'qwen',
    priority: 200,
    inputUsdPerMillion: 0.4,
    cachedInputUsdPerMillion: 0.1,
    outputUsdPerMillion: 1.2,
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  // Moonshot Kimi
  {
    family: 'kimi',
    provider: 'moonshot',
    matchPattern: 'kimi|\\bk[23](?:[-_\\s.]\\w+)?\\b',
    priority: 210,
    inputUsdPerMillion: 0.6,
    cachedInputUsdPerMillion: 0.15,
    outputUsdPerMillion: 2.5,
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  // Zhipu GLM
  {
    family: 'glm',
    provider: 'zhipu',
    matchPattern: 'glm',
    priority: 220,
    inputUsdPerMillion: 0.6,
    cachedInputUsdPerMillion: 0.11,
    outputUsdPerMillion: 2.2,
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  // xAI Grok
  {
    family: 'grok-code',
    provider: 'xai',
    matchPattern: 'grok[-_\\s.]*code|grok[-_\\s.]*fast|grok[-_\\s.]*mini',
    priority: 230,
    inputUsdPerMillion: 0.2,
    cachedInputUsdPerMillion: 0.02,
    outputUsdPerMillion: 1.5,
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
  {
    family: 'grok',
    provider: 'xai',
    matchPattern: 'grok',
    priority: 240,
    inputUsdPerMillion: 3.0,
    cachedInputUsdPerMillion: 0.75,
    outputUsdPerMillion: 15.0,
    iconUrl: null,
    updatedAt: SEED_TIMESTAMP,
  },
]

// Helpers ---------------------------------------------------------------------
let defaultPricingRulesCache: Array<{ match: RegExp; rate: ModelPricingRate }> | null = null

function getDefaultPricingRules(): Array<{ match: RegExp; rate: ModelPricingRate }> {
  if (!defaultPricingRulesCache) {
    defaultPricingRulesCache = compilePricingRules(
      DEFAULT_MODEL_PRICING_SEEDS.map((row) => ModelPricingCatalogModel.toEntry(row)),
    )
  }
  return defaultPricingRulesCache
}

function compilePricingRules(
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

function parseAliasesJson(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
  } catch {
    return []
  }
}
