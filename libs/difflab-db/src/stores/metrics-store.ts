import type {
  AttributionPayload,
  ExecutorType,
  HumanContribution,
  OwnerType,
} from '../schema/attribution.js'
import {
  emptyMetricsCounters,
  parseFlowRunMetrics,
  type ExecutionEnvironment,
  type FlowRun,
  type FlowRunModelUsage,
  type FlowRunModelUsageInput,
  type FlowRunStatus,
  type MetricsCounters,
  type MetricsGranularity,
  type RollupExecutorFilter,
  type StoredRollupGranularity,
  type TriggerSource,
} from '../schema/metrics.js'

// Constants -------------------------------------------------------------------
const DAY_MS = 86_400_000

// Types -----------------------------------------------------------------------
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
  executionEnvironment?: ExecutionEnvironment
  triggerSource?: TriggerSource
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
  startedAt: string
  endedAt?: string | null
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

/** Input payload for an admin attribution override or false-positive defect dismissal. */
export type AttributionOverrideInput = {
  ownerType?: OwnerType
  ownerUserId?: string | null
  ownerTeamId?: string | null
  attributedUserId?: string | null
  humanContribution?: HumanContribution | null
  dismissedDefect?: boolean
  reason: string
  overriddenByUserId: string
  overriddenAt?: string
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

/** Unified result returned by `MetricsStore.queryMetrics`. */
export type MetricsQueryResult = {
  granularity: MetricsGranularity
  totals: MetricsCounters
  buckets: MetricsBucketPoint[]
  byFlow: FlowSummaryPoint[]
  recentRuns: FlowRun[]
  modelUsage: FlowRunModelUsage[]
}

/** Swappable persistence interface fronting PostgreSQL, SQLite, or a future OLAP backend. */
export interface MetricsStore {
  recordFlowRuns(organizationId: string, runs: FlowRunInput[]): Promise<{ acceptedIds: string[] }>
  recordMergedPr(organizationId: string, event: MergedPrMetricEvent): Promise<void>
  recordBugEvent(organizationId: string, event: BugMetricEvent): Promise<void>
  applyDefectDelta(organizationId: string, delta: DefectBucketDelta): Promise<void>
  overrideAttribution(
    organizationId: string,
    flowRunId: string,
    input: AttributionOverrideInput,
  ): Promise<FlowRun | null>
  getFlowRunById(organizationId: string, flowRunId: string): Promise<FlowRun | null>
  queryMetrics(query: MetricsQuery): Promise<MetricsQueryResult>
  rebuildRollupsForRange(organizationId: string, from: string, to: string): Promise<void>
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

// API -------------------------------------------------------------------------
/** Compute deterministic `scope_key` string for `metrics_rollups` uniqueness. */
export function buildScopeKey(slice: Omit<RollupSlice, 'scopeKey'>): string {
  return [
    `ws:${slice.workspaceId ?? '*'}`,
    `repo:${slice.gitRemoteId ?? '*'}`,
    `user:${slice.userId ?? '*'}`,
    `exec:${slice.executorType}`,
    `flow:${slice.flowName ?? '*'}`,
  ].join('|')
}

/** Convert an ISO-8601 timestamp into its UTC ISO-week Monday `YYYY-MM-DD`. */
export function toUtcWeekStart(isoTimestamp: string): string {
  const date = new Date(isoTimestamp)
  const utcDay = date.getUTCDay()
  const diffToMonday = utcDay === 0 ? -6 : 1 - utcDay
  const monday = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) + diffToMonday * DAY_MS,
  )
  return formatUtcDate(monday)
}

/** Convert an ISO-8601 timestamp into its UTC first-of-month `YYYY-MM-DD`. */
export function toUtcMonthStart(isoTimestamp: string): string {
  const date = new Date(isoTimestamp)
  const first = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1))
  return formatUtcDate(first)
}

/** Convert a `YYYY-MM-DD` bucket key into its UTC year key `YYYY-01-01`. */
export function toUtcYearStart(bucketStart: string): string {
  return `${bucketStart.slice(0, 4)}-01-01`
}

/** Compute the stored `(granularity, bucketStart)` pairs affected by an ISO timestamp. */
export function getAffectedBuckets(
  isoTimestamp: string,
): ReadonlyArray<{ granularity: StoredRollupGranularity; bucketStart: string }> {
  return [
    { granularity: 'week', bucketStart: toUtcWeekStart(isoTimestamp) },
    { granularity: 'month', bucketStart: toUtcMonthStart(isoTimestamp) },
  ]
}

/**
 * Extract deterministic numeric deltas from arbitrary `flow_runs.metrics_json`:
 * - `number` keys sum directly (`+= value`)
 * - `boolean` keys increment by `1` when `true` (`0` when `false`)
 * - `string`, `object`, `array`, and `null` keys stay on `flow_runs` only
 */
export function extractCustomDeltas(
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
}

/** Convert a completed `FlowRun` into a signed `MetricsCounters` delta (`sign = 1` or `-1`). */
export function flowRunToDelta(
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
  const delta = emptyMetricsCounters()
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
    typeof run.metricsJson === 'string' ? parseFlowRunMetrics(run.metricsJson) : run.metricsJson
  const custom = extractCustomDeltas(parsedMetrics)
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
}

/** Apply a signed delta onto an existing `MetricsCounters` bag, clamping negative drift at 0. */
export function applyMetricsDelta(
  current: MetricsCounters,
  delta: MetricsCounters,
): MetricsCounters {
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
}

/** Sum multiple `MetricsCounters` bags (used for yearly aggregation and local reduction). */
export function mergeMetricsCounters(items: readonly MetricsCounters[]): MetricsCounters {
  let acc = emptyMetricsCounters()
  for (const item of items) {
    acc = applyMetricsDelta(acc, item)
  }
  return acc
}

/** Expand a single event's dimensions into the distinct `metrics_rollups` slices to update. */
export function expandRollupSlices(input: {
  workspaceId?: string | null
  gitRemoteId?: string | null
  userId?: string | null
  executorType?: ExecutorType | null
  flowName?: string | null
}): RollupSlice[] {
  const workspaceOpts: Array<string | null> = input.workspaceId ? [null, input.workspaceId] : [null]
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
      // Skip repo-without-workspace when workspaceId is present only if repo is org-unique; keeping it allows repo-only queries too.
      for (const userId of userOpts) {
        for (const executorType of execOpts) {
          for (const flowName of flowOpts) {
            const base = { workspaceId, gitRemoteId, userId, executorType, flowName }
            const scopeKey = buildScopeKey(base)
            if (seen.has(scopeKey)) continue
            seen.add(scopeKey)
            slices.push({ ...base, scopeKey })
          }
        }
      }
    }
  }
  return slices
}

/** Resolve consistent `(ownerType, ownerUserId, ownerTeamId, attributedUserId)` from partial run inputs. */
export function resolveFlowOwnership(input: {
  ownerType?: OwnerType
  ownerUserId?: string | null
  ownerTeamId?: string | null
  attributedUserId?: string | null
}): {
  ownerType: OwnerType
  ownerUserId: string | null
  ownerTeamId: string | null
  attributedUserId: string | null
} {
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
}

/** Sum per-model usage inputs into aggregate token and USD-micros totals for `flow_runs`. */
export function summarizeModelUsage(usage: readonly FlowRunModelUsageInput[] | undefined): {
  tokensInput: number
  tokensOutput: number
  tokensCached: number
  costUsdMicros: number
} | null {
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
}

/** Reduce a list of `FlowRun` rows in memory into totals, time buckets, and per-flow summaries. */
export function reduceFlowRuns(
  runs: readonly FlowRun[],
  granularity: MetricsGranularity,
  modelUsage: readonly FlowRunModelUsage[] = [],
): MetricsQueryResult {
  const bucketMap = new Map<string, MetricsCounters>()
  const flowMap = new Map<string, MetricsCounters>()
  let totals = emptyMetricsCounters()

  for (const run of runs) {
    const delta = flowRunToDelta(run, 1)
    totals = applyMetricsDelta(totals, delta)

    const ts = run.endedAt ?? run.startedAt
    const bucketKey =
      granularity === 'week'
        ? toUtcWeekStart(ts)
        : granularity === 'month'
          ? toUtcMonthStart(ts)
          : toUtcYearStart(toUtcMonthStart(ts))

    const existingBucket = bucketMap.get(bucketKey) ?? emptyMetricsCounters()
    bucketMap.set(bucketKey, applyMetricsDelta(existingBucket, delta))

    const existingFlow = flowMap.get(run.flowName) ?? emptyMetricsCounters()
    flowMap.set(run.flowName, applyMetricsDelta(existingFlow, delta))
  }

  const buckets: MetricsBucketPoint[] = [...bucketMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([bucketStart, counters]) => ({ bucketStart, counters }))

  const byFlow: FlowSummaryPoint[] = [...flowMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([flowName, counters]) => ({ flowName, counters }))

  const recentRuns = [...runs].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 500)
  const runIds = new Set(recentRuns.map((r) => r.id))

  return {
    granularity,
    totals,
    buckets,
    byFlow,
    recentRuns,
    modelUsage: modelUsage.filter((u) => runIds.has(u.flowRunId)),
  }
}

// Helpers ---------------------------------------------------------------------
function formatUtcDate(date: Date): string {
  const year = date.getUTCFullYear()
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const day = String(date.getUTCDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}
