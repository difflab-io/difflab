import { FlowRunModel, type FlowRun, type FlowRunModelUsage } from 'difflab-db/schema/metrics'
import { defineViewModel, quantile } from 'utils/client'
import {
  extractRunHarness,
  extractRunModels,
  normalizeHarnessName,
  shortModelName,
} from '../identity.js'
import { colorForSeriesKey, formatRepoShortLabel } from './palette.js'

// Types -----------------------------------------------------------------------
/** Outcome classification for a single flow run. */
export type RunOutcomeKind = 'clean' | 'defect' | 'no_pr' | 'failed'

/** Parsed, UI-ready flow run record shared across Flows charts, Runs table, and Run Detail drawer. */
export type EnrichedFlowRun = {
  id: string
  flowName: string
  workspaceKey: string
  workspaceColor: string
  repoSlug: string | null
  repoLabel: string
  executorType: string
  executorId: string
  ownerType: 'user' | 'team'
  ownerUserId: string | null
  ownerTeamId: string | null
  attributedUserId: string | null
  prUrl: string | null
  prNumber: string | null
  prTitle: string | null
  prMerged: boolean
  issueRef: string | null
  branchName: string | null
  status: string
  outcome: RunOutcomeKind
  durationMs: number
  linesAdded: number
  linesDeleted: number
  locChurn: number
  netLoc: number
  costUsd: number
  tokensInput: number
  tokensOutput: number
  tokensCached: number
  tokens: number
  models: string[]
  harness: string | null
  modelUsage: FlowRunModelUsage[]
  bugsTracked: number
  defectsCaused: number
  isBug: boolean
  stepsCompleted: number | null
  stepsTotal: number | null
  importedFrom: string | null
  legacySourcePath: string | null
  compatibilityNotes: string[]
  startedAt: string
  endedAt: string | null
}

/** Per-flow stacked yield breakdown for the Outcome Yield Bars chart. */
export type FlowYieldSummary = {
  flowName: string
  color: string
  total: number
  clean: number
  defect: number
  noPr: number
  failed: number
  cleanRate: number
  totalSpendUsd: number
  spendCleanUsd: number
  spendDefectUsd: number
  spendNoPrUsd: number
  spendFailedUsd: number
  costPerCleanMerge: number | null
  p50DurationMs: number
}

/** Per-step survival point for the Step Drop-off Curve chart. */
export type StepSurvivalPoint = {
  step: number
  reached: number
  pct: number
  droppedHere: number
  burnedUsd: number
}

/** One flow's step-survival curve for the Step Drop-off chart. */
export type FlowStepDropoffSeries = {
  flowName: string
  color: string
  runCount: number
  maxSteps: number
  points: StepSurvivalPoint[]
}

// API -------------------------------------------------------------------------
/** View-model projection enriching raw `FlowRun` rows with parsed telemetry, harness/model attribution, and outcome tags. */
export const EnrichedFlowRunViewModel = defineViewModel<
  readonly FlowRun[],
  EnrichedFlowRun[],
  readonly FlowRunModelUsage[] | undefined
>({
  from(runs, modelUsage = []) {
    return enrichFlowRuns(runs, modelUsage)
  },
})

/** View-model projection summarizing per-flow yield, PR merge rate, cost, and defect attribution. */
export const FlowYieldViewModel = defineViewModel<readonly EnrichedFlowRun[], FlowYieldSummary[]>({
  from: buildFlowYieldSummaries,
})

/** View-model projection computing per-step survival drop-off series per flow. */
export const StepDropoffViewModel = defineViewModel<
  readonly EnrichedFlowRun[],
  { series: FlowStepDropoffSeries[]; maxSteps: number },
  string | null | undefined
>({
  from(runs, selectedFlow = null) {
    return buildStepDropoffSeries(runs, selectedFlow)
  },
})

/** Parse raw `FlowRun` rows (plus optional `flow_run_model_usage` rows) into UI-ready `EnrichedFlowRun` items. */
export function enrichFlowRuns(
  runs: readonly FlowRun[],
  modelUsage: readonly FlowRunModelUsage[] = [],
): EnrichedFlowRun[] {
  const usageByRun = new Map<string, FlowRunModelUsage[]>()
  for (const row of modelUsage) {
    const list = usageByRun.get(row.flowRunId) ?? []
    list.push(row)
    usageByRun.set(row.flowRunId, list)
  }

  return runs.map((run) => {
    const m = FlowRunModel.parseMetricsJson(run.metricsJson) ?? {}
    const num = (k: string): number => (typeof m[k] === 'number' ? (m[k] as number) : 0)
    const linesAdded = num('linesAdded')
    const linesDeleted = num('linesDeleted')
    const prTitle = typeof m.prTitle === 'string' && m.prTitle.trim() ? m.prTitle.trim() : null
    const prMerged = num('prsMerged') > 0
    const bugsTracked = num('bugsTracked')
    const defectsCaused = num('defectsCaused')
    const isBug = bugsTracked > 0 || defectsCaused > 0
    const runUsage = (usageByRun.get(run.id) ?? []).sort(
      (a, b) => b.costUsdMicros - a.costUsdMicros,
    )
    const models =
      runUsage.length > 0
        ? [...new Set(runUsage.map((u) => shortModelName(u.model)).filter(Boolean))]
        : extractRunModels(run)
    const harness =
      (runUsage[0]?.harness ? normalizeHarnessName(runUsage[0].harness) : null) ??
      extractRunHarness(run)
    const stepsCompleted = typeof m.stepsCompleted === 'number' ? m.stepsCompleted : null
    const stepsTotal = typeof m.stepsTotal === 'number' ? m.stepsTotal : null
    const importedFrom =
      typeof m.importedFrom === 'string' && m.importedFrom.trim()
        ? m.importedFrom.trim()
        : m.imported === true
          ? 'legacy'
          : null
    const legacySourcePath =
      typeof m.legacySourcePath === 'string' && m.legacySourcePath.trim()
        ? m.legacySourcePath.trim()
        : null
    const compatibilityNotes = Array.isArray(m.compatibilityNotes)
      ? m.compatibilityNotes.filter(
          (n): n is string => typeof n === 'string' && n.trim().length > 0,
        )
      : []
    const ws = run.workspaceKey ?? 'UNSCOPED'

    let outcome: RunOutcomeKind
    if (run.status === 'failed' || run.status === 'cancelled') {
      outcome = 'failed'
    } else if (prMerged && defectsCaused > 0) {
      outcome = 'defect'
    } else if (prMerged) {
      outcome = 'clean'
    } else {
      outcome = 'no_pr'
    }

    const tokensInput = run.tokensInput ?? 0
    const tokensOutput = run.tokensOutput ?? 0
    const tokensCached = run.tokensCached ?? 0

    return {
      id: run.id,
      flowName: run.flowName,
      workspaceKey: ws,
      workspaceColor: colorForSeriesKey(ws, 'workspace'),
      repoSlug: run.repoSlug,
      repoLabel: run.repoSlug ? formatRepoShortLabel(run.repoSlug) : '—',
      executorType: run.executorType,
      executorId: run.executorId,
      ownerType: run.ownerType === 'team' ? 'team' : 'user',
      ownerUserId: run.ownerUserId ?? run.attributedUserId ?? null,
      ownerTeamId: run.ownerTeamId ?? null,
      attributedUserId: run.attributedUserId,
      prUrl: run.externalPrRef,
      prNumber: run.externalPrRef ? (run.externalPrRef.split('/').at(-1) ?? null) : null,
      prTitle,
      prMerged,
      issueRef: run.externalIssueRef,
      branchName: run.branchName,
      status: run.status,
      outcome,
      durationMs: run.durationMs ?? 0,
      linesAdded,
      linesDeleted,
      locChurn: linesAdded + linesDeleted,
      netLoc: linesAdded - linesDeleted,
      costUsd: (run.costUsdMicros ?? 0) / 1_000_000,
      tokensInput,
      tokensOutput,
      tokensCached,
      tokens: tokensInput + tokensOutput + tokensCached,
      models,
      harness,
      modelUsage: runUsage,
      bugsTracked,
      defectsCaused,
      isBug,
      stepsCompleted,
      stepsTotal,
      importedFrom,
      legacySourcePath,
      compatibilityNotes,
      startedAt: run.startedAt,
      endedAt: run.endedAt,
    }
  })
}

/** Build per-flow outcome yield summaries (merged clean / defect / no PR / failed) with $/clean merge and p50 duration. */
export function buildFlowYieldSummaries(runs: readonly EnrichedFlowRun[]): FlowYieldSummary[] {
  const byFlow = new Map<string, EnrichedFlowRun[]>()
  for (const run of runs) {
    const list = byFlow.get(run.flowName) ?? []
    list.push(run)
    byFlow.set(run.flowName, list)
  }

  const summaries: FlowYieldSummary[] = []
  for (const [flowName, list] of byFlow.entries()) {
    let clean = 0
    let defect = 0
    let noPr = 0
    let failed = 0
    let totalSpendUsd = 0
    let spendCleanUsd = 0
    let spendDefectUsd = 0
    let spendNoPrUsd = 0
    let spendFailedUsd = 0
    const durations: number[] = []

    for (const r of list) {
      totalSpendUsd += r.costUsd
      if (r.durationMs > 0) durations.push(r.durationMs)
      if (r.outcome === 'clean') {
        clean += 1
        spendCleanUsd += r.costUsd
      } else if (r.outcome === 'defect') {
        defect += 1
        spendDefectUsd += r.costUsd
      } else if (r.outcome === 'no_pr') {
        noPr += 1
        spendNoPrUsd += r.costUsd
      } else {
        failed += 1
        spendFailedUsd += r.costUsd
      }
    }

    const total = list.length
    summaries.push({
      flowName,
      color: colorForSeriesKey(flowName),
      total,
      clean,
      defect,
      noPr,
      failed,
      cleanRate: total > 0 ? clean / total : 0,
      totalSpendUsd,
      spendCleanUsd,
      spendDefectUsd,
      spendNoPrUsd,
      spendFailedUsd,
      costPerCleanMerge: clean > 0 && totalSpendUsd > 0 ? totalSpendUsd / clean : null,
      p50DurationMs: durations.length > 0 ? quantile(durations, 0.5) : 0,
    })
  }

  return summaries.sort((a, b) => b.total - a.total || b.cleanRate - a.cleanRate)
}

/** Build step-line survival curves (`%` of runs reaching step `1..N`) for the selected flow or top 4 flows. */
export function buildStepDropoffSeries(
  runs: readonly EnrichedFlowRun[],
  selectedFlow: string | null,
): { series: FlowStepDropoffSeries[]; maxSteps: number } {
  const withSteps = runs.filter((r) => r.stepsTotal !== null && r.stepsTotal > 0)
  const byFlow = new Map<string, EnrichedFlowRun[]>()
  for (const r of withSteps) {
    if (selectedFlow && r.flowName !== selectedFlow) continue
    const list = byFlow.get(r.flowName) ?? []
    list.push(r)
    byFlow.set(r.flowName, list)
  }

  const ordered = [...byFlow.entries()]
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, selectedFlow ? 1 : 4)

  let globalMaxSteps = 0
  const series: FlowStepDropoffSeries[] = ordered.map(([flowName, list]) => {
    const flowMaxSteps = Math.max(1, ...list.map((r) => r.stepsTotal ?? 1))
    if (flowMaxSteps > globalMaxSteps) globalMaxSteps = flowMaxSteps
    const n = list.length
    const points: StepSurvivalPoint[] = []
    for (let step = 1; step <= flowMaxSteps; step += 1) {
      let reached = 0
      let droppedHere = 0
      let burnedUsd = 0
      for (const r of list) {
        const comp = r.stepsCompleted ?? 0
        const tot = r.stepsTotal ?? flowMaxSteps
        if (comp >= step) {
          reached += 1
        }
        // A run dropped at `step` if it completed `step - 1` steps and did not finish all steps.
        if (comp === step - 1 && comp < tot) {
          droppedHere += 1
          burnedUsd += r.costUsd
        }
      }
      points.push({
        step,
        reached,
        pct: n > 0 ? (reached / n) * 100 : 0,
        droppedHere,
        burnedUsd,
      })
    }
    return {
      flowName,
      color: colorForSeriesKey(flowName),
      runCount: n,
      maxSteps: flowMaxSteps,
      points,
    }
  })

  return { series, maxSteps: Math.max(1, globalMaxSteps) }
}
