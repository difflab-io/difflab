import { defineViewModel, quantile } from 'utils/client'
import type { EnrichedFlowRun } from './flow-run-vm.js'
import { colorForSeriesKey } from './palette.js'

// Types -----------------------------------------------------------------------
export type WorkItemChainStep = {
  flowName: string
  color: string
  count: number
  hasRetryFailure: boolean
}

/** Grouping anchor for rolling up flow runs into work-item rows. */
export type WorkItemGroupBy = 'issue' | 'pr' | 'branch' | 'run'

/** Discrete run-count churn band for the Work tab Churn vs. Cost chart. */
export type WorkItemChurnBand = '1' | '2-3' | '4-5' | '6+'

/** Aggregated work item rolling up all flow runs touching the same issue, PR, or branch. */
export type WorkItem = {
  key: string
  type: 'issue' | 'pr' | 'branch' | 'orphan'
  displayRef: string
  title: string | null
  workspaceKey: string
  workspaceColor: string
  repoLabel: string
  issueRef: string | null
  prUrl: string | null
  prNumber: string | null
  prMerged: boolean
  branchName: string | null
  runs: EnrichedFlowRun[]
  runCount: number
  retryCount: number
  churnBand: WorkItemChurnBand
  flowChain: WorkItemChainStep[]
  totalCostUsd: number
  totalTokens: number
  linesAdded: number
  linesDeleted: number
  locChurn: number
  netLoc: number
  totalDurationMs: number
  bugsTracked: number
  defectsCaused: number
  isBug: boolean
  importedFrom: string | null
  hasImportedRuns: boolean
  finalStatus: 'success' | 'partial' | 'failed'
  isOutlier: boolean
  lastRunAt: string
}

/** Summary statistics and outlier thresholds for a collection of work items. */
export type WorkItemsSummary = {
  items: WorkItem[]
  p50CostUsd: number
  p75CostUsd: number
  p90CostUsd: number
  p25Loc: number
  outlierThresholdUsd: number
  outlierCount: number
}

// API -------------------------------------------------------------------------
/** View-model projection grouping runs into issue/PR/branch/run work items with cost percentiles and outlier flags. */
export const WorkItemViewModel = defineViewModel<
  readonly EnrichedFlowRun[],
  WorkItemsSummary,
  WorkItemGroupBy | undefined
>({
  from(runs, groupBy = 'issue') {
    return buildWorkItems(runs, groupBy)
  },
})

/**
 * Roll up flow runs into Work Items grouped by `issue` (default), `pr`, `branch`, or ungrouped `run`,
 * collapsing consecutive runs into flow chains and flagging big-spender cost outliers.
 */
export function buildWorkItems(
  runs: readonly EnrichedFlowRun[],
  groupBy: WorkItemGroupBy = 'issue',
): WorkItemsSummary {
  const grouped = groupRunsIntoWorkBuckets(runs, groupBy)
  const items: WorkItem[] = [...grouped.entries()].map(([key, group]) =>
    buildWorkItemFromGroup(key, group),
  )

  const positiveCosts = items.map((i) => i.totalCostUsd).filter((c) => c > 0)
  const p25Cost = positiveCosts.length > 0 ? quantile(positiveCosts, 0.25) : 0
  const p50CostUsd = positiveCosts.length > 0 ? quantile(positiveCosts, 0.5) : 0
  const p75CostUsd = positiveCosts.length > 0 ? quantile(positiveCosts, 0.75) : 0
  const p90CostUsd = positiveCosts.length > 0 ? quantile(positiveCosts, 0.9) : 0
  const iqr = Math.max(0, p75CostUsd - p25Cost)
  // Flag outliers beyond P90 + 1.5*IQR, or strictly above P90 when IQR is flat.
  const outlierThresholdUsd =
    positiveCosts.length >= 4
      ? Math.max(p90CostUsd, p75CostUsd + 1.5 * iqr)
      : positiveCosts.length > 0
        ? p90CostUsd
        : 0

  const locValues = items.map((i) => i.locChurn).filter((v) => v > 0)
  const p25Loc = locValues.length > 0 ? quantile(locValues, 0.25) : 0

  let outlierCount = 0
  for (const item of items) {
    if (outlierThresholdUsd > 0 && item.totalCostUsd >= outlierThresholdUsd) {
      item.isOutlier = true
      outlierCount += 1
    }
  }

  items.sort((a, b) => b.totalCostUsd - a.totalCostUsd || b.locChurn - a.locChurn)

  return {
    items,
    p50CostUsd,
    p75CostUsd,
    p90CostUsd,
    p25Loc,
    outlierThresholdUsd,
    outlierCount,
  }
}

// Helpers ---------------------------------------------------------------------
function resolveWorkGroupKey(
  run: EnrichedFlowRun,
  groupBy: WorkItemGroupBy,
): { key: string; type: WorkItem['type'] } {
  if (groupBy === 'run') {
    const type: WorkItem['type'] = run.issueRef
      ? 'issue'
      : run.prUrl
        ? 'pr'
        : run.branchName
          ? 'branch'
          : 'orphan'
    return { key: `run:${run.id}`, type }
  }
  const candidates: ReadonlyArray<{ key: string; type: WorkItem['type'] } | null> =
    groupBy === 'pr'
      ? [
          run.prUrl ? { key: `pr:${run.prUrl}`, type: 'pr' } : null,
          run.branchName
            ? { key: `branch:${run.workspaceKey}:${run.branchName}`, type: 'branch' }
            : null,
          run.issueRef ? { key: run.issueRef, type: 'issue' } : null,
        ]
      : groupBy === 'branch'
        ? [
            run.branchName
              ? { key: `branch:${run.workspaceKey}:${run.branchName}`, type: 'branch' }
              : null,
            run.prUrl ? { key: `pr:${run.prUrl}`, type: 'pr' } : null,
            run.issueRef ? { key: run.issueRef, type: 'issue' } : null,
          ]
        : [
            run.issueRef ? { key: run.issueRef, type: 'issue' } : null,
            run.prUrl ? { key: `pr:${run.prUrl}`, type: 'pr' } : null,
            run.branchName
              ? { key: `branch:${run.workspaceKey}:${run.branchName}`, type: 'branch' }
              : null,
          ]
  return candidates.find((c) => c !== null) ?? { key: `orphan:${run.id}`, type: 'orphan' }
}

function groupRunsIntoWorkBuckets(
  runs: readonly EnrichedFlowRun[],
  groupBy: WorkItemGroupBy,
): Map<string, { type: WorkItem['type']; runs: EnrichedFlowRun[] }> {
  const grouped = new Map<string, { type: WorkItem['type']; runs: EnrichedFlowRun[] }>()
  for (const run of runs) {
    const { key, type } = resolveWorkGroupKey(run, groupBy)
    const existing = grouped.get(key)
    if (existing) {
      existing.runs.push(run)
    } else {
      grouped.set(key, { type, runs: [run] })
    }
  }
  return grouped
}

function collapseFlowChain(ordered: readonly EnrichedFlowRun[]): {
  flowChain: WorkItemChainStep[]
  retryCount: number
} {
  const flowChain: WorkItemChainStep[] = []
  let retryCount = 0
  for (const run of ordered) {
    const prev = flowChain.at(-1)
    if (prev && prev.flowName === run.flowName) {
      prev.count += 1
      retryCount += 1
      if (run.status === 'failed' || run.status === 'cancelled') {
        prev.hasRetryFailure = true
      }
    } else {
      flowChain.push({
        flowName: run.flowName,
        color: colorForSeriesKey(run.flowName),
        count: 1,
        hasRetryFailure: run.status === 'failed' || run.status === 'cancelled',
      })
    }
  }
  return { flowChain, retryCount }
}

function summarizeWorkGroupTotals(ordered: readonly EnrichedFlowRun[]) {
  const seenPrUrls = new Set<string>()
  let linesAdded = 0
  let linesDeleted = 0
  let totalCostUsd = 0
  let totalTokens = 0
  let totalDurationMs = 0
  let bugsTracked = 0
  let defectsCaused = 0
  let anySucceeded = false
  let anyFailed = false
  let prMerged = false

  for (const r of ordered) {
    totalCostUsd += r.costUsd
    totalTokens += r.tokens
    totalDurationMs += r.durationMs
    bugsTracked = Math.max(bugsTracked, r.bugsTracked)
    defectsCaused = Math.max(defectsCaused, r.defectsCaused)
    if (r.status === 'succeeded') anySucceeded = true
    if (r.status === 'failed' || r.status === 'cancelled') anyFailed = true
    if (r.prMerged) prMerged = true

    if (!r.prUrl || !seenPrUrls.has(r.prUrl)) {
      if (r.prUrl) seenPrUrls.add(r.prUrl)
      linesAdded += r.linesAdded
      linesDeleted += r.linesDeleted
    }
  }
  return {
    linesAdded,
    linesDeleted,
    totalCostUsd,
    totalTokens,
    totalDurationMs,
    bugsTracked,
    defectsCaused,
    anySucceeded,
    anyFailed,
    prMerged,
  }
}

function buildWorkItemFromGroup(
  key: string,
  group: { type: WorkItem['type']; runs: EnrichedFlowRun[] },
): WorkItem {
  const ordered = [...group.runs].sort((a, b) => a.startedAt.localeCompare(b.startedAt))
  const latest = ordered.at(-1)!
  const withPr = ordered.find((r) => r.prUrl) ?? null
  const withTitle = ordered.find((r) => r.prTitle) ?? null
  const withBranch = ordered.find((r) => r.branchName) ?? null
  const withIssue = ordered.find((r) => r.issueRef) ?? null
  const { flowChain, retryCount } = collapseFlowChain(ordered)
  const {
    linesAdded,
    linesDeleted,
    totalCostUsd,
    totalTokens,
    totalDurationMs,
    bugsTracked,
    defectsCaused,
    anySucceeded,
    anyFailed,
    prMerged,
  } = summarizeWorkGroupTotals(ordered)

  const runCount = ordered.length
  const churnBand: WorkItemChurnBand =
    runCount >= 6 ? '6+' : runCount >= 4 ? '4-5' : runCount >= 2 ? '2-3' : '1'
  const finalStatus: WorkItem['finalStatus'] =
    latest.status === 'failed' || latest.status === 'cancelled'
      ? anySucceeded
        ? 'partial'
        : 'failed'
      : anyFailed
        ? 'partial'
        : 'success'

  const displayRef =
    group.type === 'issue'
      ? (withIssue?.issueRef ?? key)
      : group.type === 'pr'
        ? `${withPr?.repoLabel ?? latest.repoLabel} #${withPr?.prNumber ?? ''}`
        : group.type === 'branch'
          ? (withBranch?.branchName ?? key)
          : `${latest.flowName} · ${latest.id.slice(0, 8)}`

  const firstImported = ordered.find((r) => r.importedFrom) ?? null
  return {
    key,
    type: group.type,
    displayRef,
    title: withTitle?.prTitle ?? null,
    workspaceKey: latest.workspaceKey,
    workspaceColor: latest.workspaceColor,
    repoLabel: withPr?.repoLabel ?? latest.repoLabel,
    issueRef: withIssue?.issueRef ?? null,
    prUrl: withPr?.prUrl ?? null,
    prNumber: withPr?.prNumber ?? null,
    prMerged,
    branchName: withBranch?.branchName ?? null,
    runs: ordered,
    runCount,
    retryCount,
    churnBand,
    flowChain,
    totalCostUsd,
    totalTokens,
    importedFrom: firstImported?.importedFrom ?? null,
    hasImportedRuns: Boolean(firstImported),
    linesAdded,
    linesDeleted,
    locChurn: linesAdded + linesDeleted,
    netLoc: linesAdded - linesDeleted,
    totalDurationMs,
    bugsTracked,
    defectsCaused,
    isBug: bugsTracked > 0 || defectsCaused > 0,
    finalStatus,
    isOutlier: false,
    lastRunAt: latest.startedAt,
  }
}
