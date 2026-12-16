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
      accumulateUsageSlicedRun({
        run,
        runUsage,
        groupBy,
        bucketKey,
        prsMerged,
        prsAutorun,
        linesAdded,
        linesDeleted,
        bugsTracked,
        defectsCaused,
        savedHours,
        savedUsd,
        getOrCreate,
      })
      continue
    }

    const { rawKey, label } = resolveRunSliceIdentity(run, groupBy)
    const entry = getOrCreate(rawKey, label)
    accumulateSliceMetrics(entry, bucketKey, {
      status: run.status,
      prsMerged,
      prsAutorun,
      linesAdded,
      linesDeleted,
      bugsTracked,
      defectsCaused,
      costUsd: runCostUsd,
      tokens: runTokens,
      savedHours,
      savedUsd,
      durationMs: run.durationMs ?? 0,
    })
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

  if (all.length <= 7) {
    return assignDistinctSeriesColors(all.map(finalize), groupBy)
  }

  const top = assignDistinctSeriesColors(all.slice(0, 6).map(finalize), groupBy)
  const other = mergeOtherChildSeries(all.slice(6))
  return [...top, finalize(other)]
}

// Helpers ---------------------------------------------------------------------
function resolveRunSliceIdentity(
  run: FlowRun,
  groupBy: 'workspace' | 'repo' | 'flow' | 'ownership' | 'harness' | 'model',
): { rawKey: string; label: string } {
  if (groupBy === 'workspace') {
    const rawKey = run.workspaceKey ?? 'UNSCOPED'
    return { rawKey, label: rawKey }
  }
  if (groupBy === 'repo') {
    const rawKey = run.repoSlug ?? 'unscoped'
    return { rawKey, label: formatRepoShortLabel(rawKey) }
  }
  if (groupBy === 'ownership') {
    const rawKey = run.ownerType === 'team' ? 'team' : 'user'
    return { rawKey, label: rawKey === 'team' ? 'Team (Autonomous)' : 'Individual (Steered)' }
  }
  if (groupBy === 'harness') {
    const rawKey = extractRunHarness(run) ?? 'unrecorded'
    return { rawKey, label: formatHarnessLabel(rawKey) }
  }
  if (groupBy === 'model') {
    const rawKey = extractRunModels(run)[0] ?? 'unrecorded'
    return { rawKey, label: rawKey }
  }
  return { rawKey: run.flowName, label: run.flowName }
}

function accumulateSliceMetrics(
  entry: ChildSeriesSummary,
  bucketKey: string,
  delta: {
    status: FlowRun['status']
    prsMerged: number
    prsAutorun: number
    linesAdded: number
    linesDeleted: number
    bugsTracked: number
    defectsCaused: number
    costUsd: number
    tokens: number
    savedHours: number
    savedUsd: number
    durationMs: number
  },
): void {
  entry.runs += 1
  if (delta.status === 'succeeded') entry.succeeded += 1
  else if (delta.status === 'failed') entry.failed += 1
  entry.prsMerged += delta.prsMerged
  entry.prsAutorun += delta.prsAutorun
  entry.linesAdded += delta.linesAdded
  entry.linesDeleted += delta.linesDeleted
  entry.locChurn += delta.linesAdded + delta.linesDeleted
  entry.bugsTracked += delta.bugsTracked
  entry.defectsCaused += delta.defectsCaused
  entry.costUsd += delta.costUsd
  entry.tokens += delta.tokens
  entry.laborSavedHours += delta.savedHours
  entry.laborSavedUsd += delta.savedUsd
  entry.durationMs += delta.durationMs

  const b = (entry.byBucket[bucketKey] ??= emptyChildBucket())
  b.runs += 1
  if (delta.status === 'succeeded') b.succeeded += 1
  else if (delta.status === 'failed') b.failed += 1
  b.prsMerged += delta.prsMerged
  b.prsAutorun += delta.prsAutorun
  b.linesAdded += delta.linesAdded
  b.linesDeleted += delta.linesDeleted
  b.bugsTracked += delta.bugsTracked
  b.defectsCaused += delta.defectsCaused
  b.costUsd += delta.costUsd
  b.tokens += delta.tokens
  b.laborSavedHours += delta.savedHours
  b.laborSavedUsd += delta.savedUsd
}

function accumulateUsageSlicedRun(input: {
  run: FlowRun
  runUsage: readonly FlowRunModelUsage[]
  groupBy: 'harness' | 'model'
  bucketKey: string
  prsMerged: number
  prsAutorun: number
  linesAdded: number
  linesDeleted: number
  bugsTracked: number
  defectsCaused: number
  savedHours: number
  savedUsd: number
  getOrCreate: (rawKey: string, label: string) => ChildSeriesSummary
}): void {
  const sliceGroups = new Map<string, { label: string; costUsd: number; tokens: number }>()
  for (const u of input.runUsage) {
    const key =
      input.groupBy === 'harness'
        ? (normalizeHarnessName(u.harness) ?? 'unrecorded')
        : shortModelName(u.model) || 'unrecorded'
    const label = input.groupBy === 'harness' ? formatHarnessLabel(key) : key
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
    accumulateSliceMetrics(input.getOrCreate(rawKey, g.label), input.bucketKey, {
      status: input.run.status,
      prsMerged: input.prsMerged * weight,
      prsAutorun: input.prsAutorun * weight,
      linesAdded: Math.round(input.linesAdded * weight),
      linesDeleted: Math.round(input.linesDeleted * weight),
      bugsTracked: input.bugsTracked * weight,
      defectsCaused: input.defectsCaused * weight,
      costUsd: g.costUsd,
      tokens: g.tokens,
      savedHours: input.savedHours * weight,
      savedUsd: input.savedUsd * weight,
      durationMs: Math.round((input.run.durationMs ?? 0) * weight),
    })
  }
}

function assignDistinctSeriesColors(
  items: ChildSeriesSummary[],
  groupBy: 'workspace' | 'repo' | 'flow' | 'ownership' | 'harness' | 'model',
): ChildSeriesSummary[] {
  const resolvePinnedColor = (key: string): string | null => {
    if (groupBy === 'harness') return pinnedHarnessColor(key)
    if (groupBy === 'flow' || groupBy === 'ownership') {
      return PINNED_SERIES_COLORS[key.toLowerCase()] ?? null
    }
    return null
  }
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
    if (item.isOther || item.key === 'unrecorded' || resolvePinnedColor(item.key)) continue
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

function mergeOtherChildSeries(rest: readonly ChildSeriesSummary[]): ChildSeriesSummary {
  const other: ChildSeriesSummary = {
    key: '__other__',
    label: 'Other',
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
  return other
}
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
