import { defineModel } from 'utils/model'
import { z } from 'zod'
import { executorTypeSchema, humanContributionSchema, ownerTypeSchema } from './attribution.js'
import { isoTimestampSchema, organizationIdSchema } from './common.js'

// Constants -------------------------------------------------------------------
/** Lifecycle status of a recorded flow run. */
export const flowRunStatusSchema = z.enum(['running', 'succeeded', 'failed', 'cancelled'])

/** Time bucket granularity for metrics queries (`week`, `month`, or `year`). */
export const metricsGranularitySchema = z.enum(['week', 'month', 'year'])

/** Stored rollup granularity in `metrics_rollups` (`year` is summed from 12 `month` rows on read). */
export const storedRollupGranularitySchema = z.enum(['week', 'month'])

/** Executor filter stored on `metrics_rollups` (`all`, `human`, or `bot`). */
export const rollupExecutorFilterSchema = z.enum(['all', 'human', 'bot'])

/** Zod schema for `flow_runs` rows (mapped directly via Kysely `CamelCasePlugin`). */
export const flowRunSchema = z.strictObject({
  id: z.string().min(1),
  organizationId: organizationIdSchema,
  workspaceId: z.string().min(1).nullable().default(null),
  workspaceKey: z.string().min(1).nullable().default(null),
  gitRemoteId: z.string().min(1).nullable().default(null),
  repoSlug: z.string().min(1).nullable().default(null),
  executorType: executorTypeSchema.default('human'),
  executorId: z.string().min(1),
  ownerType: ownerTypeSchema.default('user'),
  ownerUserId: z.string().min(1).nullable().default(null),
  ownerTeamId: z.string().min(1).nullable().default(null),
  attributedUserId: z.string().min(1).nullable().default(null),
  externalAuthorRef: z.string().min(1).nullable().default(null),
  humanContribution: humanContributionSchema.nullable().default(null),
  attributionJson: z.string().nullable().default(null),
  parentFlowRunId: z.string().min(1).nullable().default(null),
  flowName: z.string().trim().min(1),
  flowRev: z.string().min(1).nullable().default(null),
  status: flowRunStatusSchema.default('running'),
  branchName: z.string().min(1).nullable().default(null),
  externalPrRef: z.string().min(1).nullable().default(null),
  externalIssueRef: z.string().min(1).nullable().default(null),
  durationMs: z.number().int().nonnegative().nullable().default(null),
  tokensInput: z.number().int().nonnegative().nullable().default(null),
  tokensOutput: z.number().int().nonnegative().nullable().default(null),
  tokensCached: z.number().int().nonnegative().nullable().default(null),
  costUsdMicros: z.number().int().nonnegative().nullable().default(null),
  metricsJson: z.string().nullable().default(null),
  startedAt: isoTimestampSchema,
  endedAt: isoTimestampSchema.nullable().default(null),
  syncedAt: isoTimestampSchema.nullable().default(null),
})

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

/** Structured numeric counters stored inside `metrics_rollups.counters_json`. */
export const metricsCountersSchema = z.strictObject({
  runs: z.number().default(0),
  succeeded: z.number().default(0),
  failed: z.number().default(0),
  cancelled: z.number().default(0),
  durationMs: z.number().default(0),
  tokensInput: z.number().default(0),
  tokensOutput: z.number().default(0),
  tokensCached: z.number().default(0),
  costUsdMicros: z.number().default(0),
  prsMerged: z.number().default(0),
  prsAutorun: z.number().default(0),
  prsAutomerged: z.number().default(0),
  linesAdded: z.number().default(0),
  linesDeleted: z.number().default(0),
  reviewCyclesSum: z.number().default(0),
  reviewCyclesCount: z.number().default(0),
  bugsTracked: z.number().default(0),
  defectsCaused: z.number().default(0),
  custom: z.record(z.string(), z.number()).default({}),
})

/** Zod schema for `metrics_rollups` rows (mapped directly via Kysely `CamelCasePlugin`). */
export const metricsRollupSchema = z.strictObject({
  id: z.string().min(1),
  organizationId: organizationIdSchema,
  workspaceId: z.string().min(1).nullable().default(null),
  gitRemoteId: z.string().min(1).nullable().default(null),
  userId: z.string().min(1).nullable().default(null),
  executorType: rollupExecutorFilterSchema.default('all'),
  flowName: z.string().min(1).nullable().default(null),
  granularity: storedRollupGranularitySchema,
  bucketStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'bucketStart must be YYYY-MM-DD'),
  scopeKey: z.string().min(1),
  countersJson: z.string().min(2),
  updatedAt: isoTimestampSchema,
})

// Types -----------------------------------------------------------------------
/** Lifecycle status of a flow run. */
export type FlowRunStatus = z.infer<typeof flowRunStatusSchema>

/** Query time granularity (`week`, `month`, or `year`). */
export type MetricsGranularity = z.infer<typeof metricsGranularitySchema>

/** Persisted rollup granularity (`week` or `month`). */
export type StoredRollupGranularity = z.infer<typeof storedRollupGranularitySchema>

/** Executor slice filter stored on `metrics_rollups`. */
export type RollupExecutorFilter = z.infer<typeof rollupExecutorFilterSchema>

/** Persisted `FlowRun` row model shared between SQLite and PostgreSQL. */
export type FlowRun = z.infer<typeof flowRunSchema>

/** Persisted per-model token and cost usage row linked to a `FlowRun`. */
export type FlowRunModelUsage = z.infer<typeof flowRunModelUsageSchema>

/** Caller input for recording one model's token and cost spend on a flow run. */
export type FlowRunModelUsageInput = z.infer<typeof flowRunModelUsageInputSchema>

/** Aggregated counter bag stored in `metrics_rollups.counters_json`. */
export type MetricsCounters = z.infer<typeof metricsCountersSchema>

/** Persisted `MetricsRollup` row model in PostgreSQL. */
export type MetricsRollup = z.infer<typeof metricsRollupSchema>

// Constants -------------------------------------------------------------------
const CANONICAL_FLOW_ALIASES: Readonly<Record<string, string>> = {
  'auto-plan': 'autoplan',
  'auto-spec': 'autospec',
  'auto-review': 'autoreview',
  'auto-fix': 'autofix',
  'auto-merge': 'automerge',
  'auto-blame': 'autoblame',
}

// API -------------------------------------------------------------------------
/** Model definition for `FlowRun` records and domain normalization/parsing methods. */
export const FlowRunModel = defineModel({
  schema: flowRunSchema,
  methods: {
    /** Normalize known hyphenated flow aliases (for example `auto-plan` -> `autoplan`). */
    normalizeFlowName(raw: string): string {
      const normalized = raw.trim().toLowerCase()
      return CANONICAL_FLOW_ALIASES[normalized] ?? normalized
    },
    /** Map raw artifact status text (`Completed`, `Blocked`, etc.) to a `FlowRunStatus`. */
    mapArtifactStatus(raw: string): FlowRunStatus {
      const normalized = raw.trim().toLowerCase()
      if (normalized === 'completed' || normalized === 'succeeded' || normalized === 'done') {
        return 'succeeded'
      }
      if (normalized === 'failed' || normalized === 'blocked' || normalized === 'error') {
        return 'failed'
      }
      if (normalized === 'cancelled' || normalized === 'canceled') {
        return 'cancelled'
      }
      return 'running'
    },
    /** Safely parse a serialized `flow_runs.metrics_json` string into a plain object. */
    parseMetricsJson(raw: string | null | undefined): Record<string, unknown> | null {
      if (!raw) return null
      try {
        const parsed: unknown = JSON.parse(raw)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>
        }
        return null
      } catch {
        return null
      }
    },
    /** Extract raw harness identifier from `metricsJson` or `attributionJson.contributors`. */
    extractRawHarness(run: {
      metricsJson?: string | null
      attributionJson?: string | null
    }): string | null {
      const metrics = FlowRunModel.parseMetricsJson(run.metricsJson)
      if (typeof metrics?.harness === 'string' && metrics.harness.trim()) {
        return metrics.harness.trim()
      }
      if (typeof metrics?.agent === 'string' && metrics.agent.trim()) {
        return metrics.agent.trim()
      }
      const attribution = FlowRunModel.parseMetricsJson(run.attributionJson)
      if (Array.isArray(attribution?.contributors)) {
        for (const entry of attribution.contributors) {
          if (
            entry &&
            typeof entry === 'object' &&
            typeof (entry as Record<string, unknown>).harness === 'string' &&
            ((entry as Record<string, unknown>).harness as string).trim()
          ) {
            return ((entry as Record<string, unknown>).harness as string).trim()
          }
        }
      }
      return null
    },
    /** Extract deduplicated normalized model names from `metricsJson` and `attributionJson`. */
    extractModels(run: { metricsJson?: string | null; attributionJson?: string | null }): string[] {
      const seen = new Set<string>()
      const result: string[] = []
      const add = (raw: unknown) => {
        if (typeof raw !== 'string') return
        const name = FlowRunModelUsageModel.shortModelName(raw)
        if (!name || name === 'unrecorded' || seen.has(name)) return
        seen.add(name)
        result.push(name)
      }

      const metrics = FlowRunModel.parseMetricsJson(run.metricsJson)
      if (Array.isArray(metrics?.models)) {
        for (const model of metrics.models) add(model)
      } else if (typeof metrics?.model === 'string') {
        add(metrics.model)
      }

      const attribution = FlowRunModel.parseMetricsJson(run.attributionJson)
      if (Array.isArray(attribution?.contributors)) {
        for (const entry of attribution.contributors) {
          if (entry && typeof entry === 'object') {
            add((entry as Record<string, unknown>).model)
          }
        }
      }
      return result
    },
  },
})

/** Model definition for `FlowRunModelUsage` records and model-name normalization. */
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
  },
})

/** Model definition for `MetricsRollup` records and counter bag parsing. */
export const MetricsRollupModel = defineModel({
  schema: metricsRollupSchema,
  methods: {
    /** Create an all-zero `MetricsCounters` object. */
    emptyCounters(): MetricsCounters {
      return {
        runs: 0,
        succeeded: 0,
        failed: 0,
        cancelled: 0,
        durationMs: 0,
        tokensInput: 0,
        tokensOutput: 0,
        tokensCached: 0,
        costUsdMicros: 0,
        prsMerged: 0,
        prsAutorun: 0,
        prsAutomerged: 0,
        linesAdded: 0,
        linesDeleted: 0,
        reviewCyclesSum: 0,
        reviewCyclesCount: 0,
        bugsTracked: 0,
        defectsCaused: 0,
        custom: {},
      }
    },
    /** Safely parse a serialized `metrics_rollups.counters_json` string. */
    parseCounters(raw: string | null | undefined): MetricsCounters {
      if (!raw) return MetricsRollupModel.emptyCounters()
      try {
        const parsed: unknown = JSON.parse(raw)
        const result = metricsCountersSchema.safeParse(parsed)
        return result.success ? result.data : MetricsRollupModel.emptyCounters()
      } catch {
        return MetricsRollupModel.emptyCounters()
      }
    },
  },
})
