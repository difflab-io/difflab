import {
  FlowRunModel,
  type FlowRun,
  type FlowRunModelUsage,
  type MetricsGranularity,
} from 'difflab-db/schema/metrics'
import { defineViewModel } from 'utils/client'
import {
  extractRunHarness,
  extractRunModels,
  formatHarnessLabel,
  normalizeHarnessName,
  pinnedHarnessColor,
  shortModelName,
} from '../identity.js'
import {
  CATEGORICAL_COLORS,
  colorForSeriesKey,
  formatRepoShortLabel,
  OTHER_SERIES_COLOR,
  PINNED_SERIES_COLORS,
  toBucketKey,
  type FormulaInputs,
} from './palette.js'

// Types -----------------------------------------------------------------------
/** Per-bucket counters for a single child workspace or repository series. */
export type ChildBucketCounters = {
  runs: number
  succeeded: number
  failed: number
  prsMerged: number
  prsAutorun: number
  linesAdded: number
  linesDeleted: number
  bugsTracked: number
  defectsCaused: number
  costUsd: number
  tokens: number
  laborSavedHours: number
  laborSavedUsd: number
}

/** Aggregated summary + time series for one child workspace or repository. */
export type ChildSeriesSummary = {
  key: string
  label: string
  color: string
  isOther?: boolean
  runs: number
  succeeded: number
  failed: number
  successRate: number
  prsMerged: number
  prsAutorun: number
  linesAdded: number
  linesDeleted: number
  locChurn: number
  bugsTracked: number
  defectsCaused: number
  defectRate: number
  costUsd: number
  costPerPr: number | null
  tokens: number
  laborSavedHours: number
  laborSavedUsd: number
  durationMs: number
  byBucket: Record<string, ChildBucketCounters>
  sparkRuns: number[]
}

/** Input bundle projected into sliced child series via `ChildSeriesViewModel.from`. */
export type ChildSeriesInput = {
  readonly runs: readonly FlowRun[]
  readonly modelUsage?: readonly FlowRunModelUsage[]
  readonly bucketKeys: readonly string[]
  readonly granularity: MetricsGranularity
  readonly groupBy: 'workspace' | 'repo' | 'flow' | 'ownership' | 'harness' | 'model'
  readonly formula: FormulaInputs
}

// API -------------------------------------------------------------------------
/** View-model projection grouping runs and model usage into top-N + Other time-series slices. */
export const ChildSeriesViewModel = defineViewModel<ChildSeriesInput, ChildSeriesSummary[]>({
  from(input) {
    return buildChildSeries(
      input.runs,
      input.bucketKeys,
      input.granularity,
      input.groupBy,
      input.formula,
      input.modelUsage,
    )
  },
})

/** Group runs and optional model usage into top-N + Other child time-series slices. */
export function buildChildSeries(
  runs: readonly FlowRun[],
  bucketKeys: readonly string[],
  granularity: MetricsGranularity,
  groupBy: 'workspace' | 'repo' | 'flow' | 'ownership' | 'harness' | 'model',
  formula: FormulaInputs,
  modelUsage: readonly FlowRunModelUsage[] = [],
): ChildSeriesSummary[] {
  const map = new Map<string, ChildSeriesSummary>()
  const usageByRun = new Map<string, FlowRunModelUsage[]>()
  for (const row of modelUsage) {
    const list = usageByRun.get(row.flowRunId) ?? []
    list.push(row)
    usageByRun.set(row.flowRunId, list)
  }

  const getOrCreate = (rawKey: string, label: string): ChildSeriesSummary => {
    let entry = map.get(rawKey)
    if (!entry) {
      entry = {
        key: rawKey,
        label,
        color: colorForSeriesKey(rawKey, groupBy),
        runs: 0,
        succeeded: 0,
        failed: 0,
        successRate: 0,
        prsMerged: 0,
        prsAutorun: 0,
        linesAdded: 0,
        linesDeleted: 0,
        locChurn: 0,
        bugsTracked: 0,
        defectsCaused: 0,
        defectRate: 0,
        costUsd: 0,
        costPerPr: null,
        tokens: 0,
        laborSavedHours: 0,
        laborSavedUsd: 0,
        durationMs: 0,
        byBucket: {},
        sparkRuns: [],
      }
      map.set(rawKey, entry)
    }
    return entry
  }

  for (const run of runs) {
    if (run.status === 'running') continue

    const parsed = FlowRunModel.parseMetricsJson(run.metricsJson) ?? {}
    const num = (k: string): number => (typeof parsed[k] === 'number' ? (parsed[k] as number) : 0)

    const prsMerged = num('prsMerged')
    const prsAutorun = num('prsAutorun')
    const linesAdded = num('linesAdded')
    const linesDeleted = num('linesDeleted')
    const bugsTracked = num('bugsTracked')
    const defectsCaused = num('defectsCaused')
    const runCostUsd = (run.costUsdMicros ?? 0) / 1_000_000
    const runTokens = (run.tokensInput ?? 0) + (run.tokensOutput ?? 0) + (run.tokensCached ?? 0)
    const flowMin = run.status === 'succeeded' ? (formula.flowMinutes[run.flowName] ?? 15) : 0
    const locMin =
      prsAutorun > 0 ? ((linesAdded + linesDeleted) / 100) * formula.minutesPer100Loc : 0
    const savedHours = (flowMin + locMin) / 60
    const savedUsd = savedHours * formula.hourlyRateUsd
    const bucketKey = toBucketKey(run.endedAt ?? run.startedAt, granularity)

    // For harness or model slicing, attribute exact token & cost spend from `flow_run_model_usage` rows.
    const runUsage = usageByRun.get(run.id) ?? []
    if ((groupBy === 'harness' || groupBy === 'model') && runUsage.length > 0) {
      const sliceGroups = new Map<string, { label: string; costUsd: number; tokens: number }>()
      for (const u of runUsage) {
        const key =
          groupBy === 'harness'
            ? (normalizeHarnessName(u.harness) ?? 'unrecorded')
            : shortModelName(u.model) || 'unrecorded'
        const label = groupBy === 'harness' ? formatHarnessLabel(key) : key
        const cur = sliceGroups.get(key)
        const uCost = u.costUsdMicros / 1_000_000
        const uTok = u.tokensInput + u.tokensOutput + u.tokensCached
        if (cur) {
          cur.costUsd += uCost
          cur.tokens += uTok
        } else {
          sliceGroups.set(key, { label, costUsd: uCost, tokens: uTok })
        }
      }
      const totalSliceCost = [...sliceGroups.values()].reduce((s, g) => s + g.costUsd, 0)
      const sliceCount = Math.max(1, sliceGroups.size)

      for (const [rawKey, g] of sliceGroups.entries()) {
        const weight = totalSliceCost > 0 ? g.costUsd / totalSliceCost : 1 / sliceCount
        const entry = getOrCreate(rawKey, g.label)
        entry.runs += 1
        if (run.status === 'succeeded') entry.succeeded += 1
        else if (run.status === 'failed') entry.failed += 1
        entry.prsMerged += prsMerged * weight
        entry.prsAutorun += prsAutorun * weight
        entry.linesAdded += Math.round(linesAdded * weight)
        entry.linesDeleted += Math.round(linesDeleted * weight)
        entry.locChurn += Math.round((linesAdded + linesDeleted) * weight)
        entry.bugsTracked += bugsTracked * weight
        entry.defectsCaused += defectsCaused * weight
        entry.costUsd += g.costUsd
        entry.tokens += g.tokens
        entry.laborSavedHours += savedHours * weight
        entry.laborSavedUsd += savedUsd * weight
        entry.durationMs += Math.round((run.durationMs ?? 0) * weight)

        const b = (entry.byBucket[bucketKey] ??= emptyChildBucket())
        b.runs += 1
        if (run.status === 'succeeded') b.succeeded += 1
        else if (run.status === 'failed') b.failed += 1
        b.prsMerged += prsMerged * weight
        b.prsAutorun += prsAutorun * weight
        b.linesAdded += Math.round(linesAdded * weight)
        b.linesDeleted += Math.round(linesDeleted * weight)
        b.bugsTracked += bugsTracked * weight
        b.defectsCaused += defectsCaused * weight
        b.costUsd += g.costUsd
        b.tokens += g.tokens
        b.laborSavedHours += savedHours * weight
        b.laborSavedUsd += savedUsd * weight
      }
      continue
    }

    const rawKey =
      groupBy === 'workspace'
        ? (run.workspaceKey ?? 'UNSCOPED')
        : groupBy === 'repo'
          ? (run.repoSlug ?? 'unscoped')
          : groupBy === 'ownership'
            ? run.ownerType === 'team'
              ? 'team'
              : 'user'
            : groupBy === 'harness'
              ? (extractRunHarness(run) ?? 'unrecorded')
              : groupBy === 'model'
                ? (extractRunModels(run)[0] ?? 'unrecorded')
                : run.flowName
    const label =
      groupBy === 'repo'
        ? formatRepoShortLabel(rawKey)
        : groupBy === 'ownership'
          ? rawKey === 'team'
            ? 'Team (Autonomous)'
            : 'Individual (Steered)'
          : groupBy === 'harness'
            ? formatHarnessLabel(rawKey)
            : rawKey

    const entry = getOrCreate(rawKey, label)
    entry.runs += 1
    if (run.status === 'succeeded') entry.succeeded += 1
    else if (run.status === 'failed') entry.failed += 1
    entry.prsMerged += prsMerged
    entry.prsAutorun += prsAutorun
    entry.linesAdded += linesAdded
    entry.linesDeleted += linesDeleted
    entry.locChurn += linesAdded + linesDeleted
    entry.bugsTracked += bugsTracked
    entry.defectsCaused += defectsCaused
    entry.costUsd += runCostUsd
    entry.tokens += runTokens
    entry.laborSavedHours += savedHours
    entry.laborSavedUsd += savedUsd
    entry.durationMs += run.durationMs ?? 0

    const b = (entry.byBucket[bucketKey] ??= emptyChildBucket())
    b.runs += 1
    if (run.status === 'succeeded') b.succeeded += 1
    else if (run.status === 'failed') b.failed += 1
    b.prsMerged += prsMerged
    b.prsAutorun += prsAutorun
    b.linesAdded += linesAdded
    b.linesDeleted += linesDeleted
    b.bugsTracked += bugsTracked
    b.defectsCaused += defectsCaused
    b.costUsd += runCostUsd
    b.tokens += runTokens
    b.laborSavedHours += savedHours
    b.laborSavedUsd += savedUsd
  }

  const all = [...map.values()].sort((a, b) => b.runs - a.runs || b.costUsd - a.costUsd)

  const finalize = (item: ChildSeriesSummary): ChildSeriesSummary => {
    item.successRate = item.runs > 0 ? item.succeeded / item.runs : 0
    item.defectRate = item.prsMerged > 0 ? Math.min(1, item.defectsCaused / item.prsMerged) : 0
    item.costPerPr = item.prsMerged > 0 && item.costUsd > 0 ? item.costUsd / item.prsMerged : null
    item.laborSavedHours = Math.round(item.laborSavedHours * 10) / 10
    item.laborSavedUsd = Math.round(item.laborSavedUsd)
    item.sparkRuns = bucketKeys.map((k) => item.byBucket[k]?.runs ?? 0)
    return item
  }

  const resolvePinnedColor = (key: string): string | null => {
    if (groupBy === 'harness') return pinnedHarnessColor(key)
    if (groupBy === 'flow' || groupBy === 'ownership') {
      return PINNED_SERIES_COLORS[key.toLowerCase()] ?? null
    }
    return null
  }

  const assignDistinctColors = (items: ChildSeriesSummary[]): ChildSeriesSummary[] => {
    const used = new Set<string>()
    for (const item of items) {
      if (item.isOther || item.key === 'unrecorded') continue
      const pinned = resolvePinnedColor(item.key)
      if (pinned) {
        item.color = pinned
        used.add(pinned)
      }
    }
    let paletteIdx = 0
    for (const item of items) {
      if (item.isOther || item.key === 'unrecorded') continue
      if (resolvePinnedColor(item.key)) continue
      let chosen = CATEGORICAL_COLORS[paletteIdx % CATEGORICAL_COLORS.length]!
      for (let tries = 0; tries < CATEGORICAL_COLORS.length; tries += 1) {
        const candidate = CATEGORICAL_COLORS[(paletteIdx + tries) % CATEGORICAL_COLORS.length]!
        if (!used.has(candidate)) {
          chosen = candidate
          paletteIdx = paletteIdx + tries + 1
          break
        }
      }
      used.add(chosen)
      item.color = chosen
    }
    return items
  }

  if (all.length <= 7) {
    return assignDistinctColors(all.map(finalize))
  }

  const top = assignDistinctColors(all.slice(0, 6).map(finalize))
  const rest = all.slice(6)
  const other: ChildSeriesSummary = {
    key: '__other__',
    label: `Other (${rest.length})`,
    color: OTHER_SERIES_COLOR,
    isOther: true,
    runs: 0,
    succeeded: 0,
    failed: 0,
    successRate: 0,
    prsMerged: 0,
    prsAutorun: 0,
    linesAdded: 0,
    linesDeleted: 0,
    locChurn: 0,
    bugsTracked: 0,
    defectsCaused: 0,
    defectRate: 0,
    costUsd: 0,
    costPerPr: null,
    tokens: 0,
    laborSavedHours: 0,
    laborSavedUsd: 0,
    durationMs: 0,
    byBucket: {},
    sparkRuns: [],
  }
  for (const item of rest) {
    other.runs += item.runs
    other.succeeded += item.succeeded
    other.failed += item.failed
    other.prsMerged += item.prsMerged
    other.prsAutorun += item.prsAutorun
    other.linesAdded += item.linesAdded
    other.linesDeleted += item.linesDeleted
    other.locChurn += item.locChurn
    other.bugsTracked += item.bugsTracked
    other.defectsCaused += item.defectsCaused
    other.costUsd += item.costUsd
    other.tokens += item.tokens
    other.laborSavedHours += item.laborSavedHours
    other.laborSavedUsd += item.laborSavedUsd
    other.durationMs += item.durationMs
    for (const [bk, vals] of Object.entries(item.byBucket)) {
      const ob = (other.byBucket[bk] ??= emptyChildBucket())
      ob.runs += vals.runs
      ob.succeeded += vals.succeeded
      ob.failed += vals.failed
      ob.prsMerged += vals.prsMerged
      ob.prsAutorun += vals.prsAutorun
      ob.linesAdded += vals.linesAdded
      ob.linesDeleted += vals.linesDeleted
      ob.bugsTracked += vals.bugsTracked
      ob.defectsCaused += vals.defectsCaused
      ob.costUsd += vals.costUsd
      ob.tokens += vals.tokens
      ob.laborSavedHours += vals.laborSavedHours
      ob.laborSavedUsd += vals.laborSavedUsd
    }
  }
  return [...top, finalize(other)]
}

// Helpers ---------------------------------------------------------------------
function emptyChildBucket(): ChildBucketCounters {
  return {
    runs: 0,
    succeeded: 0,
    failed: 0,
    prsMerged: 0,
    prsAutorun: 0,
    linesAdded: 0,
    linesDeleted: 0,
    bugsTracked: 0,
    defectsCaused: 0,
    costUsd: 0,
    tokens: 0,
    laborSavedHours: 0,
    laborSavedUsd: 0,
  }
}
