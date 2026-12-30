import { toUtcMonthStart, toUtcWeekStart, toUtcYearStart } from 'utils/datex'
import { defineModel } from 'utils/model'
import { z } from 'zod'
import {
  executorTypeSchema,
  humanContributionSchema,
  ownerTypeSchema,
  type AttributionPayload,
  type ExecutorType,
  type HumanContribution,
  type OwnerType,
} from './attribution.js'
import { isoTimestampSchema, organizationIdSchema } from './common.js'
import {
  FlowRunModelUsageModel,
  type FlowRunModelUsage,
  type FlowRunModelUsageInput,
} from './flow-run-model-usage.js'
import {
  MetricsRollupModel,
  type FlowSummaryPoint,
  type MetricsBucketPoint,
  type MetricsCounters,
  type MetricsGranularity,
} from './metrics-rollup.js'

// Constants -------------------------------------------------------------------
/** Lifecycle status of a recorded flow run. */
export const flowRunStatusSchema = z.enum(['running', 'succeeded', 'failed', 'cancelled'])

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
  environment: z.enum(['local', 'remote']).nullable().default(null),
  runtimeKind: z.enum(['host', 'docker', 'k8s-job', 'agent-sandbox']).nullable().default(null),
  currentPhase: z.string().min(1).nullable().default(null),
  logTail: z.string().nullable().default(null),
  dispatchJobId: z.string().min(1).nullable().default(null),
  startedAt: isoTimestampSchema,
  endedAt: isoTimestampSchema.nullable().default(null),
  syncedAt: isoTimestampSchema.nullable().default(null),
})

const CANONICAL_FLOW_ALIASES: Readonly<Record<string, string>> = {
  'auto-plan': 'autoplan',
  'auto-spec': 'autospec',
  'auto-review': 'autoreview',
  'auto-fix': 'autofix',
  'auto-merge': 'automerge',
  'auto-blame': 'autoblame',
}

// Types -----------------------------------------------------------------------
/** Lifecycle status of a flow run. */
export type FlowRunStatus = z.infer<typeof flowRunStatusSchema>

/** Persisted `FlowRun` row model shared between SQLite and PostgreSQL. */
export type FlowRun = z.infer<typeof flowRunSchema>

/** Input payload for recording or draining a flow run. */
export type FlowRunInput = {
  id: string
  workspaceId?: string | null
  workspaceKey?: string | null
  gitRemoteId?: string | null
  repoSlug?: string | null
  executorType?: ExecutorType
  executorId: string
  ownerType?: OwnerType
  ownerUserId?: string | null
  ownerTeamId?: string | null
  attributedUserId?: string | null
  externalAuthorRef?: string | null
  humanContribution?: HumanContribution | null
  attributionJson?: AttributionPayload | Record<string, unknown> | null
  parentFlowRunId?: string | null
  flowName: string
  flowRev?: string | null
  status: FlowRunStatus
  branchName?: string | null
  externalPrRef?: string | null
  externalIssueRef?: string | null
  durationMs?: number | null
  tokensInput?: number | null
  tokensOutput?: number | null
  tokensCached?: number | null
  costUsdMicros?: number | null
  modelUsage?: FlowRunModelUsageInput[]
  metricsJson?: Record<string, unknown> | null
  environment?: 'local' | 'remote' | null
  runtimeKind?: 'host' | 'docker' | 'k8s-job' | 'agent-sandbox' | null
  currentPhase?: string | null
  logTail?: string | null
  dispatchJobId?: string | null
  startedAt: string
  endedAt?: string | null
}

/** Unified result returned by `MetricsStore.queryMetrics` and `FlowRunModel.reduceRuns`. */
export type MetricsQueryResult = {
  granularity: MetricsGranularity
  totals: MetricsCounters
  buckets: MetricsBucketPoint[]
  byFlow: FlowSummaryPoint[]
  recentRuns: FlowRun[]
  modelUsage: FlowRunModelUsage[]
}

/** Normalized ownership tuple persisted on `flow_runs`. */
export type ResolvedFlowOwnership = {
  ownerType: OwnerType
  ownerUserId: string | null
  ownerTeamId: string | null
  attributedUserId: string | null
}

// API -------------------------------------------------------------------------
/** Model definition for `FlowRun` records and domain normalization, delta, and reduction methods. */
export const FlowRunModel = defineModel({
  schema: flowRunSchema,
  methods: {
    /** Convert a `FlowRunInput` payload into a persisted `FlowRun` row with normalized ownership and usage totals. */
    fromInput(organizationId: string, run: FlowRunInput, syncedAt: string | null = null): FlowRun {
      const ownership = FlowRunModel.resolveOwnership({
        ownerType: run.ownerType,
        ownerUserId: run.ownerUserId,
        ownerTeamId: run.ownerTeamId,
        attributedUserId: run.attributedUserId,
      })
      const usageTotals = FlowRunModelUsageModel.summarize(run.modelUsage)
      return {
        id: run.id,
        organizationId,
        workspaceId: run.workspaceId ?? null,
        workspaceKey: run.workspaceKey ?? null,
        gitRemoteId: run.gitRemoteId ?? null,
        repoSlug: run.repoSlug ?? null,
        executorType: run.executorType ?? 'human',
        executorId: run.executorId,
        ownerType: ownership.ownerType,
        ownerUserId: ownership.ownerUserId,
        ownerTeamId: ownership.ownerTeamId,
        attributedUserId: ownership.attributedUserId,
        externalAuthorRef: run.externalAuthorRef ?? null,
        humanContribution: run.humanContribution ?? null,
        attributionJson: run.attributionJson ? JSON.stringify(run.attributionJson) : null,
        parentFlowRunId: run.parentFlowRunId ?? null,
        flowName: run.flowName,
        flowRev: run.flowRev ?? null,
        status: run.status,
        branchName: run.branchName ?? null,
        externalPrRef: run.externalPrRef ?? null,
        externalIssueRef: run.externalIssueRef ?? null,
        durationMs: run.durationMs ?? null,
        tokensInput: run.tokensInput ?? usageTotals?.tokensInput ?? null,
        tokensOutput: run.tokensOutput ?? usageTotals?.tokensOutput ?? null,
        tokensCached: run.tokensCached ?? usageTotals?.tokensCached ?? null,
        costUsdMicros: run.costUsdMicros ?? usageTotals?.costUsdMicros ?? null,
        metricsJson: run.metricsJson ? JSON.stringify(run.metricsJson) : null,
        environment: run.environment ?? null,
        runtimeKind: run.runtimeKind ?? null,
        currentPhase: run.currentPhase ?? null,
        logTail: run.logTail ?? null,
        dispatchJobId: run.dispatchJobId ?? null,
        startedAt: run.startedAt,
        endedAt: run.endedAt ?? null,
        syncedAt,
      }
    },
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
    /**
     * Extract deterministic numeric deltas from arbitrary `flow_runs.metrics_json`:
     * - `number` keys sum directly (`+= value`)
     * - `boolean` keys increment by `1` when `true` (`0` when `false`)
     * - `string`, `object`, `array`, and `null` keys stay on `flow_runs` only
     */
    extractCustomDeltas(
      metricsJson: Record<string, unknown> | null | undefined,
    ): Record<string, number> {
      if (!metricsJson) return {}
      const custom: Record<string, number> = {}
      for (const [key, value] of Object.entries(metricsJson)) {
        if (typeof value === 'number' && Number.isFinite(value)) {
          custom[key] = value
        } else if (typeof value === 'boolean') {
          if (value) custom[key] = 1
        }
      }
      return custom
    },
    /** Convert a completed `FlowRun` into a signed `MetricsCounters` delta (`sign = 1` or `-1`). */
    toDelta(
      run: Pick<
        FlowRun,
        | 'status'
        | 'durationMs'
        | 'tokensInput'
        | 'tokensOutput'
        | 'tokensCached'
        | 'costUsdMicros'
        | 'metricsJson'
      >,
      sign: 1 | -1 = 1,
    ): MetricsCounters {
      const delta = MetricsRollupModel.emptyCounters()
      delta.runs = sign
      if (run.status === 'succeeded') delta.succeeded = sign
      else if (run.status === 'failed') delta.failed = sign
      else if (run.status === 'cancelled') delta.cancelled = sign

      delta.durationMs = sign * (run.durationMs ?? 0)
      delta.tokensInput = sign * (run.tokensInput ?? 0)
      delta.tokensOutput = sign * (run.tokensOutput ?? 0)
      delta.tokensCached = sign * (run.tokensCached ?? 0)
      delta.costUsdMicros = sign * (run.costUsdMicros ?? 0)

      const parsedMetrics =
        typeof run.metricsJson === 'string'
          ? FlowRunModel.parseMetricsJson(run.metricsJson)
          : run.metricsJson
      const custom = FlowRunModel.extractCustomDeltas(parsedMetrics)
      for (const [key, value] of Object.entries(custom)) {
        if (key === 'prsMerged') delta.prsMerged = sign * value
        else if (key === 'prsAutorun') delta.prsAutorun = sign * value
        else if (key === 'prsAutomerged') delta.prsAutomerged = sign * value
        else if (key === 'linesAdded') delta.linesAdded = sign * value
        else if (key === 'linesDeleted') delta.linesDeleted = sign * value
        else if (key === 'reviewCycles') {
          delta.reviewCyclesSum = sign * value
          delta.reviewCyclesCount = sign
        } else if (key === 'bugsTracked') delta.bugsTracked = sign * value
        else if (key === 'defectsCaused') delta.defectsCaused = sign * value
        else delta.custom[key] = sign * value
      }
      return delta
    },
    /** Resolve consistent `(ownerType, ownerUserId, ownerTeamId, attributedUserId)` from partial inputs. */
    resolveOwnership(input: {
      ownerType?: OwnerType
      ownerUserId?: string | null
      ownerTeamId?: string | null
      attributedUserId?: string | null
    }): ResolvedFlowOwnership {
      const userId = input.ownerUserId ?? input.attributedUserId ?? null
      const ownerType: OwnerType = input.ownerType ?? (userId ? 'user' : 'team')
      if (ownerType === 'team') {
        return {
          ownerType: 'team',
          ownerUserId: null,
          ownerTeamId: input.ownerTeamId ?? null,
          attributedUserId: null,
        }
      }
      return {
        ownerType: 'user',
        ownerUserId: userId,
        ownerTeamId: null,
        attributedUserId: userId,
      }
    },
    /** Reduce a list of `FlowRun` rows in memory into totals, time buckets, and per-flow summaries. */
    reduceRuns(
      runs: readonly FlowRun[],
      granularity: MetricsGranularity,
      modelUsage: readonly FlowRunModelUsage[] = [],
    ): MetricsQueryResult {
      const bucketMap = new Map<string, MetricsCounters>()
      const flowMap = new Map<string, MetricsCounters>()
      let totals = MetricsRollupModel.emptyCounters()

      for (const run of runs) {
        const delta = FlowRunModel.toDelta(run, 1)
        totals = MetricsRollupModel.applyDelta(totals, delta)

        const ts = run.endedAt ?? run.startedAt
        const bucketKey =
          granularity === 'week'
            ? toUtcWeekStart(ts)
            : granularity === 'month'
              ? toUtcMonthStart(ts)
              : toUtcYearStart(toUtcMonthStart(ts))

        const existingBucket = bucketMap.get(bucketKey) ?? MetricsRollupModel.emptyCounters()
        bucketMap.set(bucketKey, MetricsRollupModel.applyDelta(existingBucket, delta))

        const existingFlow = flowMap.get(run.flowName) ?? MetricsRollupModel.emptyCounters()
        flowMap.set(run.flowName, MetricsRollupModel.applyDelta(existingFlow, delta))
      }

      const buckets: MetricsBucketPoint[] = [...bucketMap.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([bucketStart, counters]) => ({ bucketStart, counters }))

      const byFlow: FlowSummaryPoint[] = [...flowMap.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([flowName, counters]) => ({ flowName, counters }))

      const recentRuns = [...runs]
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
        .slice(0, 500)
      const runIds = new Set(recentRuns.map((r) => r.id))

      return {
        granularity,
        totals,
        buckets,
        byFlow,
        recentRuns,
        modelUsage: modelUsage.filter((u) => runIds.has(u.flowRunId)),
      }
    },
  },
})
