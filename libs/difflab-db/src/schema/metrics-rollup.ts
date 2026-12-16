import { toUtcMonthStart, toUtcWeekStart } from 'utils/datex'
import { defineModel } from 'utils/model'
import { z } from 'zod'
import type { ExecutorType, OwnerType } from './attribution.js'
import { isoTimestampSchema, organizationIdSchema } from './common.js'

// Constants -------------------------------------------------------------------
/** Default per-flow baseline human minutes saved (never derived from CI runtime). */
export const DEFAULT_FLOW_BASELINE_MINUTES: Readonly<Record<string, number>> = {
  autospec: 45,
  autofix: 35,
  autoreview: 20,
  automerge: 10,
  autoblame: 25,
}

/** Fallback baseline minutes for custom flows without an explicit org override. */
export const DEFAULT_CUSTOM_FLOW_MINUTES = 15

/** Default blended hourly rate in USD for formulaic labor-saved display. */
export const DEFAULT_HOURLY_RATE_USD = 100

/** Time bucket granularity for metrics queries (`week`, `month`, or `year`). */
export const metricsGranularitySchema = z.enum(['week', 'month', 'year'])

/** Stored rollup granularity in `metrics_rollups` (`year` is summed from 12 `month` rows on read). */
export const storedRollupGranularitySchema = z.enum(['week', 'month'])

/** Executor filter stored on `metrics_rollups` (`all`, `human`, or `bot`). */
export const rollupExecutorFilterSchema = z.enum(['all', 'human', 'bot'])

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
/** Query time granularity (`week`, `month`, or `year`). */
export type MetricsGranularity = z.infer<typeof metricsGranularitySchema>

/** Persisted rollup granularity (`week` or `month`). */
export type StoredRollupGranularity = z.infer<typeof storedRollupGranularitySchema>

/** Executor slice filter stored on `metrics_rollups`. */
export type RollupExecutorFilter = z.infer<typeof rollupExecutorFilterSchema>

/** Aggregated counter bag stored in `metrics_rollups.counters_json`. */
export type MetricsCounters = z.infer<typeof metricsCountersSchema>

/** Persisted `MetricsRollup` row model in PostgreSQL. */
export type MetricsRollup = z.infer<typeof metricsRollupSchema>

/** Scope filter applied to metrics queries and rollup slices. */
export type MetricsScope = {
  organizationId: string
  workspaceId?: string | null
  gitRemoteId?: string | null
  userId?: string | null
  ownerType?: OwnerType | null
  executorType?: ExecutorType | null
}

/** Unified query parameters for `MetricsStore.queryMetrics`. */
export type MetricsQuery = MetricsScope & {
  granularity: MetricsGranularity
  from: string
  to: string
  flowName?: string | null
}

/** Input payload for recording a merged PR webhook or historical backfill event. */
export type MergedPrMetricEvent = {
  workspaceId?: string | null
  gitRemoteId?: string | null
  authorUserId?: string | null
  executorType?: ExecutorType
  linesAdded: number
  linesDeleted: number
  reviewCycles: number
  hadAutorun: boolean
  autoMerged: boolean
  mergedAt: string
}

/** Input payload for recording a bug issue webhook or historical backfill event. */
export type BugMetricEvent = {
  workspaceId?: string | null
  gitRemoteId?: string | null
  reporterUserId?: string | null
  reportedAt: string
}

/** Input payload for incrementing or decrementing `defectsCaused` on an originating bucket. */
export type DefectBucketDelta = {
  workspaceId?: string | null
  gitRemoteId?: string | null
  userId?: string | null
  executorType?: ExecutorType | null
  flowName?: string | null
  originatedAt: string
  delta: 1 | -1
}

/** Single time-bucketed metrics row returned by `queryMetrics`. */
export type MetricsBucketPoint = {
  bucketStart: string
  counters: MetricsCounters
}

/** Per-flow summary row returned by `queryMetrics`. */
export type FlowSummaryPoint = {
  flowName: string
  counters: MetricsCounters
}

/** Scoped breakdown row (by workspace or repository) returned by `queryMetrics`. */
export type ScopeBreakdownPoint = {
  id: string
  counters: MetricsCounters
}

/** Concrete scope slice key components used to index `metrics_rollups`. */
export type RollupSlice = {
  workspaceId: string | null
  gitRemoteId: string | null
  userId: string | null
  executorType: RollupExecutorFilter
  flowName: string | null
  scopeKey: string
}

/** Org-configurable formulaic labor-saved baseline settings. */
export type LaborSavedFormulaConfig = {
  hourlyRateUsd: number
  flowMinutes: Record<string, number>
  minutesPer100Loc: number
}

/** Derived formulaic labor-saved estimate returned by `MetricsRollupModel.computeLaborSaved`. */
export type DerivedLaborSaved = {
  hours: number
  usd: number
  formula: LaborSavedFormulaConfig
}

// API -------------------------------------------------------------------------
/** Model definition for `MetricsRollup` records, counter arithmetic, and rollup slice expansion. */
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
    /** Apply a signed delta onto an existing `MetricsCounters` bag, clamping negative drift at 0. */
    applyDelta(current: MetricsCounters, delta: MetricsCounters): MetricsCounters {
      const nextCustom: Record<string, number> = { ...current.custom }
      for (const [key, value] of Object.entries(delta.custom)) {
        const updated = (nextCustom[key] ?? 0) + value
        if (updated === 0) {
          delete nextCustom[key]
        } else {
          nextCustom[key] = updated
        }
      }

      return {
        runs: Math.max(0, current.runs + delta.runs),
        succeeded: Math.max(0, current.succeeded + delta.succeeded),
        failed: Math.max(0, current.failed + delta.failed),
        cancelled: Math.max(0, current.cancelled + delta.cancelled),
        durationMs: Math.max(0, current.durationMs + delta.durationMs),
        tokensInput: Math.max(0, current.tokensInput + delta.tokensInput),
        tokensOutput: Math.max(0, current.tokensOutput + delta.tokensOutput),
        tokensCached: Math.max(0, current.tokensCached + delta.tokensCached),
        costUsdMicros: Math.max(0, current.costUsdMicros + delta.costUsdMicros),
        prsMerged: Math.max(0, current.prsMerged + delta.prsMerged),
        prsAutorun: Math.max(0, current.prsAutorun + delta.prsAutorun),
        prsAutomerged: Math.max(0, current.prsAutomerged + delta.prsAutomerged),
        linesAdded: Math.max(0, current.linesAdded + delta.linesAdded),
        linesDeleted: Math.max(0, current.linesDeleted + delta.linesDeleted),
        reviewCyclesSum: Math.max(0, current.reviewCyclesSum + delta.reviewCyclesSum),
        reviewCyclesCount: Math.max(0, current.reviewCyclesCount + delta.reviewCyclesCount),
        bugsTracked: Math.max(0, current.bugsTracked + delta.bugsTracked),
        defectsCaused: Math.max(0, current.defectsCaused + delta.defectsCaused),
        custom: nextCustom,
      }
    },
    /** Sum multiple `MetricsCounters` bags (used for yearly aggregation and local reduction). */
    mergeCounters(items: readonly MetricsCounters[]): MetricsCounters {
      let acc = MetricsRollupModel.emptyCounters()
      for (const item of items) {
        acc = MetricsRollupModel.applyDelta(acc, item)
      }
      return acc
    },
    /** Compute deterministic `scope_key` string for `metrics_rollups` uniqueness. */
    buildScopeKey(slice: Omit<RollupSlice, 'scopeKey'>): string {
      return [
        `ws:${slice.workspaceId ?? '*'}`,
        `repo:${slice.gitRemoteId ?? '*'}`,
        `user:${slice.userId ?? '*'}`,
        `exec:${slice.executorType}`,
        `flow:${slice.flowName ?? '*'}`,
      ].join('|')
    },
    /** Compute the stored `(granularity, bucketStart)` pairs affected by an ISO timestamp. */
    affectedBuckets(
      isoTimestamp: string,
    ): ReadonlyArray<{ granularity: StoredRollupGranularity; bucketStart: string }> {
      return [
        { granularity: 'week', bucketStart: toUtcWeekStart(isoTimestamp) },
        { granularity: 'month', bucketStart: toUtcMonthStart(isoTimestamp) },
      ]
    },
    /** Expand a single event's dimensions into the distinct `metrics_rollups` slices to update. */
    expandSlices(input: {
      workspaceId?: string | null
      gitRemoteId?: string | null
      userId?: string | null
      executorType?: ExecutorType | null
      flowName?: string | null
    }): RollupSlice[] {
      const workspaceOpts: Array<string | null> = input.workspaceId
        ? [null, input.workspaceId]
        : [null]
      const repoOpts: Array<string | null> = input.gitRemoteId ? [null, input.gitRemoteId] : [null]
      const userOpts: Array<string | null> = input.userId ? [null, input.userId] : [null]
      const execOpts: RollupExecutorFilter[] = input.executorType
        ? ['all', input.executorType]
        : ['all']
      const flowOpts: Array<string | null> = input.flowName ? [null, input.flowName] : [null]

      const seen = new Set<string>()
      const slices: RollupSlice[] = []

      for (const workspaceId of workspaceOpts) {
        for (const gitRemoteId of repoOpts) {
          for (const userId of userOpts) {
            for (const executorType of execOpts) {
              for (const flowName of flowOpts) {
                const base = { workspaceId, gitRemoteId, userId, executorType, flowName }
                const scopeKey = MetricsRollupModel.buildScopeKey(base)
                if (seen.has(scopeKey)) continue
                seen.add(scopeKey)
                slices.push({ ...base, scopeKey })
              }
            }
          }
        }
      }
      return slices
    },
    /** Formulaically derive human labor saved from completed flow counts and PR LOC (never from CI runtime). */
    computeLaborSaved(
      totals: MetricsCounters,
      byFlow: ReadonlyArray<{ flowName: string; counters: MetricsCounters }>,
      formula: LaborSavedFormulaConfig,
    ): DerivedLaborSaved {
      let totalMinutes = 0
      if (byFlow.length > 0) {
        for (const entry of byFlow) {
          const perRun = formula.flowMinutes[entry.flowName] ?? DEFAULT_CUSTOM_FLOW_MINUTES
          totalMinutes += entry.counters.succeeded * perRun
        }
      } else {
        totalMinutes += totals.succeeded * DEFAULT_CUSTOM_FLOW_MINUTES
      }

      const totalLoc = totals.linesAdded + totals.linesDeleted
      if (totalLoc > 0 && totals.prsAutorun > 0 && totals.prsMerged > 0) {
        const autorunShare = Math.min(1, totals.prsAutorun / totals.prsMerged)
        totalMinutes += ((totalLoc * autorunShare) / 100) * formula.minutesPer100Loc
      }

      const hours = Math.round((totalMinutes / 60) * 10) / 10
      const usd = Math.round(hours * formula.hourlyRateUsd * 100) / 100
      return { hours, usd, formula }
    },
    /** Derive estimated human labor saved (hours & USD) for a single `MetricsBucketPoint`. */
    computeBucketLaborSaved(
      bucket: MetricsBucketPoint,
      formula: LaborSavedFormulaConfig,
    ): { hours: number; usd: number } {
      const c = bucket.counters
      const flowMin = c.succeeded * (formula.flowMinutes.autospec ?? 45)
      const loc = c.linesAdded + c.linesDeleted
      const locMin =
        loc > 0 && c.prsMerged > 0
          ? ((loc * (c.prsAutorun / Math.max(1, c.prsMerged))) / 100) * formula.minutesPer100Loc
          : 0
      const hours = Math.round(((flowMin + locMin) / 60) * 10) / 10
      return {
        hours,
        usd: Math.round(hours * formula.hourlyRateUsd * 100) / 100,
      }
    },
  },
})
