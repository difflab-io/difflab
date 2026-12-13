import { defineModel } from 'utils/model'
import { z } from 'zod'
import { executorTypeSchema, humanContributionSchema, ownerTypeSchema } from './attribution.js'
import { isoTimestampSchema, organizationIdSchema } from './common.js'

// Constants -------------------------------------------------------------------
/** Lifecycle status of a recorded flow run. */
export const flowRunStatusSchema = z.enum(['running', 'succeeded', 'failed', 'cancelled'])

/** Execution environment where a flow ran (`local` machine or `remote_sandbox`). */
export const executionEnvironmentSchema = z.enum(['local', 'remote_sandbox'])

/** Trigger mechanism that started a flow run. */
export const triggerSourceSchema = z.enum(['cli', 'webhook', 'schedule'])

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
  executionEnvironment: executionEnvironmentSchema.default('local'),
  triggerSource: triggerSourceSchema.default('cli'),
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

/** Execution environment (`local` or `remote_sandbox`). */
export type ExecutionEnvironment = z.infer<typeof executionEnvironmentSchema>

/** Trigger source (`cli`, `webhook`, or `schedule`). */
export type TriggerSource = z.infer<typeof triggerSourceSchema>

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

// API -------------------------------------------------------------------------
/** Model definition for `FlowRun` records. */
export const FlowRunModel = defineModel({ schema: flowRunSchema })

/** Model definition for `FlowRunModelUsage` records. */
export const FlowRunModelUsageModel = defineModel({ schema: flowRunModelUsageSchema })

/** Model definition for `MetricsRollup` records. */
export const MetricsRollupModel = defineModel({ schema: metricsRollupSchema })

/** Create an all-zero `MetricsCounters` object. */
export function emptyMetricsCounters(): MetricsCounters {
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
}

/** Safely parse a serialized `metrics_rollups.counters_json` string. */
export function parseMetricsCounters(raw: string | null | undefined): MetricsCounters {
  if (!raw) return emptyMetricsCounters()
  try {
    const parsed: unknown = JSON.parse(raw)
    const result = metricsCountersSchema.safeParse(parsed)
    return result.success ? result.data : emptyMetricsCounters()
  } catch {
    return emptyMetricsCounters()
  }
}

/** Safely parse a serialized `flow_runs.metrics_json` string into a plain object. */
export function parseFlowRunMetrics(
  raw: string | null | undefined,
): Record<string, unknown> | null {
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
}
