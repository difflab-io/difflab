import { defineModel } from 'utils/model'
import { z } from 'zod'
import { organizationIdSchema } from './common.js'

// Constants -------------------------------------------------------------------
/** Zod schema for `flow_run_model_usage` rows recording per-model token spend and cost per flow run. */
export const flowRunModelUsageSchema = z.strictObject({
  id: z.string().min(1),
  flowRunId: z.string().min(1),
  organizationId: organizationIdSchema,
  harness: z.string().trim().min(1).nullable().default(null),
  model: z.string().trim().min(1),
  tokensInput: z.number().int().nonnegative().default(0),
  tokensOutput: z.number().int().nonnegative().default(0),
  tokensCached: z.number().int().nonnegative().default(0),
  costUsdMicros: z.number().int().nonnegative().default(0),
  calls: z.number().int().positive().default(1),
})

/** Input schema for attaching one per-model usage breakdown item to a flow run. */
export const flowRunModelUsageInputSchema = z.strictObject({
  harness: z.string().trim().min(1).nullable().optional(),
  model: z.string().trim().min(1),
  tokensInput: z.number().int().nonnegative().default(0),
  tokensOutput: z.number().int().nonnegative().default(0),
  tokensCached: z.number().int().nonnegative().default(0),
  costUsdMicros: z.number().int().nonnegative().default(0),
  calls: z.number().int().positive().default(1),
})

// Types -----------------------------------------------------------------------
/** Persisted per-model token and cost usage row linked to a `FlowRun`. */
export type FlowRunModelUsage = z.infer<typeof flowRunModelUsageSchema>

/** Caller input for recording one model's token and cost spend on a flow run. */
export type FlowRunModelUsageInput = z.infer<typeof flowRunModelUsageInputSchema>

/** Aggregate token and USD-micros totals computed across per-model usage items. */
export type ModelUsageTotals = {
  tokensInput: number
  tokensOutput: number
  tokensCached: number
  costUsdMicros: number
}

// API -------------------------------------------------------------------------
/** Model definition for `FlowRunModelUsage` records, model-name normalization, and usage summation. */
export const FlowRunModelUsageModel = defineModel({
  schema: flowRunModelUsageSchema,
  methods: {
    /** Shorten and sanitize provider-prefixed model names for filters, tables, and charts. */
    shortModelName(model: string): string {
      const stripped = model
        .split(/\.\s|\n/)[0]!
        .replace(/^anthropic\//i, '')
        .replace(/^google\//i, '')
        .replace(/^openai\//i, '')
        .replace(/\s*\((?:low|medium|high|thinking|fast|default)\)\s*$/i, '')
        .replace(/-(?:low|medium|high)$/i, '')
        .trim()
      const slugged = /\s/.test(stripped)
        ? stripped
            .toLowerCase()
            .replace(/[^a-z0-9.]+/g, '-')
            .replace(/^-+|-+$/g, '')
        : stripped
      return slugged
        .replace(/-20\d{6}$/, '')
        .replace(/^(claude-(?:opus|sonnet|haiku)-\d+)-(\d+)$/i, '$1.$2')
    },
    /** Sum per-model usage inputs into aggregate token and USD-micros totals for `flow_runs`. */
    summarize(usage: readonly FlowRunModelUsageInput[] | undefined): ModelUsageTotals | null {
      if (!usage || usage.length === 0) return null
      let tokensInput = 0
      let tokensOutput = 0
      let tokensCached = 0
      let costUsdMicros = 0
      for (const item of usage) {
        tokensInput += item.tokensInput ?? 0
        tokensOutput += item.tokensOutput ?? 0
        tokensCached += item.tokensCached ?? 0
        costUsdMicros += item.costUsdMicros ?? 0
      }
      return { tokensInput, tokensOutput, tokensCached, costUsdMicros }
    },
  },
})
