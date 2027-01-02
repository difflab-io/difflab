import type { AttributionOverrideInput } from '../schema/attribution.js'
import type { FlowRun, FlowRunInput, MetricsQueryResult } from '../schema/flow-run.js'
import type {
  BugMetricEvent,
  DefectBucketDelta,
  MergedPrMetricEvent,
  MetricsQuery,
} from '../schema/metrics-rollup.js'

// Types -----------------------------------------------------------------------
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
  listExistingFlowRunIds(
    organizationId: string,
    candidateIds: readonly string[],
  ): Promise<Set<string>>
  getEarliestFlowRunStartedAt(organizationId: string): Promise<string | null>
  queryMetrics(query: MetricsQuery): Promise<MetricsQueryResult>
  rebuildRollupsForRange(organizationId: string, from: string, to: string): Promise<void>
}
