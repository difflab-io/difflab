import type { FlowRun, FlowRunModelUsage, MetricsBucketPoint, MetricsGranularity } from 'difflab-db'
import {
  extractRunHarness,
  extractRunModels,
  formatHarnessLabel,
  normalizeHarnessName,
  pinnedHarnessColor,
  shortModelName,
} from '$lib/metrics/identity.js'

export { formatHarnessLabel, normalizeHarnessName, shortModelName }

// Constants -------------------------------------------------------------------
/** Stable categorical palette + slate "Other" slot (avoids semantic emerald/rose). */
export const CATEGORICAL_COLORS = [
  '#38bdf8', // sky
  '#a78bfa', // violet
  '#f59e0b', // amber
  '#2dd4bf', // teal
  '#f472b6', // pink
  '#818cf8', // indigo
  '#fb923c', // orange
  '#22d3ee', // cyan
] as const

const PINNED_SERIES_COLORS: Readonly<Record<string, string>> = {
  autospec: '#38bdf8', // sky
  autoplan: '#f59e0b', // amber
  autoreview: '#a78bfa', // violet
  autofix: '#fb923c', // orange
  automerge: '#2dd4bf', // teal
  autoblame: '#f472b6', // pink
  user: '#38bdf8', // individual-owned (steered)
  team: '#f59e0b', // team-owned (autonomous)
}

export const OTHER_SERIES_COLOR = '#94a3b8'

export const SEMANTIC_COLORS = {
  pos: '#10b981', // emerald-500
  neg: '#f43f5e', // rose-500
  warn: '#f59e0b', // amber-500
  violet: '#8b5cf6', // violet-500
  sky: '#0ea5e9', // sky-500
  muted: '#71717a', // zinc-500
} as const

// Types -----------------------------------------------------------------------
export type DeltaPolarity = 'up-good' | 'up-bad' | 'neutral'
export type DeltaTone = 'pos' | 'neg' | 'neutral'

/** Supported chart slice dimensions on the Analytics view. */
export type SliceDimension =
  'off' | 'workspace' | 'repo' | 'flow' | 'ownership' | 'harness' | 'model'

/** Computed period-over-period delta badge values. */
export type MetricDelta = {
  pct: number | null
  direction: 'up' | 'down' | 'flat'
  tone: DeltaTone
  label: string
}

/** Git-diff proportional 5-block bar breakdown. */
export type DiffBlocks = {
  green: number
  red: number
  muted: number
}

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

/** Labor-saved formula inputs needed to compute per-bucket and per-child labor saved. */
export type FormulaInputs = {
  hourlyRateUsd: number
  flowMinutes: Record<string, number>
  minutesPer100Loc: number
}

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

/** Per-model usage, spend, and optional slice-by (workspace/repo/flow) spend breakdown row. */
export type ModelSpendRow = {
  model: string
  color: string
  runs: number
  tokens: number
  costUsd: number
  avgCostPerRun: number | null
  sharePct: number
  bySlice: Array<{ key: string; label: string; color: string; costUsd: number; sharePct: number }>
}

/** One collapsed segment in a work item's flow chain (for example `autospec ×2`). */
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
/** Assign a deterministic categorical color to a workspace, repo, model, flow, or harness key. */
export function colorForSeriesKey(key: string): string {
  if (key === '__other__' || key === 'unrecorded') return OTHER_SERIES_COLOR
  const pinned = PINNED_SERIES_COLORS[key.toLowerCase()] ?? pinnedHarnessColor(key)
  if (pinned) return pinned
  let hash = 2166136261
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  const idx = Math.abs(hash) % CATEGORICAL_COLORS.length
  return CATEGORICAL_COLORS[idx] ?? CATEGORICAL_COLORS[0]
}

/** Compute period-over-period percentage delta with polarity-aware semantic tone. */
export function computePeriodDelta(
  current: number,
  previous: number,
  polarity: DeltaPolarity,
): MetricDelta {
  if (previous <= 0 && current <= 0) {
    return { pct: null, direction: 'flat', tone: 'neutral', label: '0%' }
  }
  if (previous <= 0) {
    const tone: DeltaTone =
      polarity === 'up-good' ? 'pos' : polarity === 'up-bad' ? 'neg' : 'neutral'
    return { pct: 1, direction: 'up', tone, label: 'new' }
  }
  const pct = (current - previous) / previous
  if (Math.abs(pct) < 0.01) {
    return { pct, direction: 'flat', tone: 'neutral', label: '0.0%' }
  }
  const direction = pct > 0 ? 'up' : 'down'
  const sign = pct > 0 ? 1 : -1
  const polarityMul = polarity === 'up-bad' ? -1 : polarity === 'up-good' ? 1 : 0
  const score = sign * polarityMul
  const tone: DeltaTone = score > 0 ? 'pos' : score < 0 ? 'neg' : 'neutral'
  return {
    pct,
    direction,
    tone,
    label: `${Math.abs(pct * 100).toFixed(1)}%`,
  }
}

/** Compute git-diff style proportional green/red/muted blocks (`diffstat` bar). */
export function computeDiffBlocks(added: number, deleted: number, total = 5): DiffBlocks {
  const sum = added + deleted
  if (sum <= 0) return { green: 0, red: 0, muted: total }
  let green = Math.round((added / sum) * total)
  let red = total - green
  if (added > 0 && green === 0) {
    green = 1
    red = Math.max(0, total - 1)
  } else if (deleted > 0 && red === 0) {
    red = 1
    green = Math.max(0, total - 1)
  }
  return { green, red, muted: Math.max(0, total - green - red) }
}

/** Format compact numbers (`1.2k`, `389.2k`, `1.4M`). */
export function fmtCompact(n: number): string {
  const abs = Math.abs(n)
  if (abs >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (abs >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return String(Math.round(n))
}

/** Format currency cleanly (`$2,198`, `$42.50`, `$0`). */
export function fmtCurrency(usd: number): string {
  if (usd >= 1000) {
    return `$${Math.round(usd).toLocaleString('en-US')}`
  }
  if (usd >= 10) return `$${usd.toFixed(0)}`
  if (usd > 0) return `$${usd.toFixed(2)}`
  return '$0'
}

/** Format integer with commas (`389,197`). */
export function fmtInt(n: number): string {
  return Math.round(n).toLocaleString('en-US')
}

/** Format a bucket start date (`2026-11-01`) as a compact axis label (`Nov`, `Nov 02`, `2026`). */
export function fmtBucketLabel(bucketStart: string, granularity: MetricsGranularity): string {
  const [y, m, d] = bucketStart.split('-')
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ]
  const mon = months[Math.max(0, Number(m) - 1)] ?? m ?? ''
  if (granularity === 'year') return y ?? bucketStart
  if (granularity === 'month') return `${mon} '${(y ?? '').slice(2)}`
  return `${mon} ${d ?? ''}`
}

/** Compute a clean upper bound for an axis domain. */
export function niceMax(rawMax: number): number {
  if (rawMax <= 0) return 1
  const exp = Math.floor(Math.log10(rawMax))
  const mag = 10 ** exp
  const norm = rawMax / mag
  if (norm <= 1) return mag
  if (norm <= 1.5) return 1.5 * mag
  if (norm <= 2) return 2 * mag
  if (norm <= 2.5) return 2.5 * mag
  if (norm <= 5) return 5 * mag
  return 10 * mag
}

/** Generate evenly spaced Y-axis ticks from `0` to `max`. */
export function buildTicks(max: number, count = 4): number[] {
  const safeMax = niceMax(max)
  const step = safeMax / count
  return Array.from({ length: count + 1 }, (_, i) => i * step)
}

/** Compute median of a numeric array (used for quadrant crosshairs). */
export function median(values: readonly number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1) return sorted[mid] ?? 0
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2
}

/** Build a lightweight inline SVG polyline path for a sparkline. */
export function buildSparklinePath(
  values: readonly number[],
  width: number,
  height: number,
  pad = 2,
): string {
  if (values.length === 0) return ''
  if (values.length === 1) {
    const y = height / 2
    return `M${pad},${y} L${width - pad},${y}`
  }
  const max = Math.max(...values, 1)
  const min = Math.min(...values, 0)
  const span = Math.max(1e-6, max - min)
  const stepX = (width - pad * 2) / (values.length - 1)
  return values
    .map((v, i) => {
      const x = pad + i * stepX
      const y = height - pad - ((v - min) / span) * (height - pad * 2)
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`
    })
    .join(' ')
}

/**
 * Build a monotone-X cubic Bezier SVG path (Fritsch-Carlson) that never overshoots data extrema.
 * Falls back to straight segments when fewer than 3 points are provided.
 */
export function buildMonotoneLinePath(points: ReadonlyArray<{ x: number; y: number }>): string {
  const n = points.length
  if (n === 0) return ''
  if (n === 1) {
    const p = points[0]!
    return `M${p.x.toFixed(1)},${p.y.toFixed(1)}`
  }
  if (n <= 2) {
    return points
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
      .join(' ')
  }

  const dx: number[] = []
  const dy: number[] = []
  const slopes: number[] = []
  for (let i = 0; i < n - 1; i += 1) {
    const a = points[i]!
    const b = points[i + 1]!
    const dxi = Math.max(1e-6, b.x - a.x)
    const dyi = b.y - a.y
    dx.push(dxi)
    dy.push(dyi)
    slopes.push(dyi / dxi)
  }

  const tangents: number[] = new Array<number>(n).fill(0)
  tangents[0] = slopes[0] ?? 0
  tangents[n - 1] = slopes[n - 2] ?? 0
  for (let i = 1; i < n - 1; i += 1) {
    const sPrev = slopes[i - 1] ?? 0
    const sNext = slopes[i] ?? 0
    if (sPrev * sNext <= 0) {
      tangents[i] = 0
    } else {
      const w1 = 2 * dx[i]! + dx[i - 1]!
      const w2 = dx[i]! + 2 * dx[i - 1]!
      tangents[i] = (w1 + w2) / (w1 / sPrev + w2 / sNext)
    }
  }

  let d = `M${points[0]!.x.toFixed(1)},${points[0]!.y.toFixed(1)}`
  for (let i = 0; i < n - 1; i += 1) {
    const p0 = points[i]!
    const p1 = points[i + 1]!
    const h = dx[i]! / 3
    const c1x = p0.x + h
    const c1y = p0.y + tangents[i]! * h
    const c2x = p1.x - h
    const c2y = p1.y - tangents[i + 1]! * h
    d += ` C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${p1.x.toFixed(1)},${p1.y.toFixed(1)}`
  }
  return d
}

/** Build a closed monotone-X area path between `topPoints` and a flat `baselineY`. */
export function buildMonotoneAreaPath(
  topPoints: ReadonlyArray<{ x: number; y: number }>,
  baselineY: number,
): string {
  if (topPoints.length === 0) return ''
  const line = buildMonotoneLinePath(topPoints)
  const first = topPoints[0]!
  const last = topPoints.at(-1)!
  return `${line} L${last.x.toFixed(1)},${baselineY.toFixed(1)} L${first.x.toFixed(1)},${baselineY.toFixed(1)} Z`
}

/** Compute estimated labor saved (hours & USD) for a single `MetricsBucketPoint`. */
export function bucketLaborSaved(
  bucket: MetricsBucketPoint,
  formula: FormulaInputs,
): { hours: number; usd: number } {
  const c = bucket.counters
  const flowMin = c.succeeded * (formula.flowMinutes.autospec ?? 45)
  const loc = c.linesAdded + c.linesDeleted
  const locMin =
    loc > 0 && c.prsMerged > 0
      ? ((loc * (c.prsAutorun / Math.max(1, c.prsMerged))) / 100) * formula.minutesPer100Loc
      : 0
  const hours = Math.round(((flowMin + locMin) / 60) * 10) / 10
  return { hours, usd: Math.round(hours * formula.hourlyRateUsd) }
}

/**
 * Group `recentRuns` into child workspace, repository, flow, ownership, harness, or model summaries
 * with per-bucket time-series, collapsing children beyond top 6 into `Other`.
 * Harness and model slices read true per-model `flow_run_model_usage` rows when available.
 */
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
        color: colorForSeriesKey(rawKey),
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

    const parsed = parseMetricsJsonSafe(run.metricsJson)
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

  const assignDistinctColors = (items: ChildSeriesSummary[]): ChildSeriesSummary[] => {
    const used = new Set<string>()
    for (const item of items) {
      if (item.isOther || item.key === 'unrecorded') continue
      const pinned = PINNED_SERIES_COLORS[item.key] ?? pinnedHarnessColor(item.key)
      if (pinned) {
        item.color = pinned
        used.add(pinned)
      }
    }
    let paletteIdx = 0
    for (const item of items) {
      if (item.isOther || item.key === 'unrecorded') continue
      const pinned = PINNED_SERIES_COLORS[item.key] ?? pinnedHarnessColor(item.key)
      if (pinned) continue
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

/** Format milliseconds as a compact human duration (`12m`, `1h 04m`, `42s`). */
export function formatDurationMs(ms: number): string {
  if (ms <= 0) return '—'
  const sec = Math.round(ms / 1000)
  const hr = Math.floor(sec / 3600)
  const min = Math.floor((sec % 3600) / 60)
  const rem = sec % 60
  if (hr > 0) return `${hr}h ${min}m`
  return min > 0 ? `${min}m ${rem}s` : `${rem}s`
}

/** Compute quantile `q` (`0..1`) of a numeric array using linear interpolation. */
export function quantile(values: readonly number[], q: number): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  if (sorted.length === 1) return sorted[0] ?? 0
  const pos = Math.max(0, Math.min(1, q)) * (sorted.length - 1)
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  const frac = pos - lo
  return (sorted[lo] ?? 0) * (1 - frac) + (sorted[hi] ?? 0) * frac
}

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
    const m = parseMetricsJsonSafe(run.metricsJson)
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
      workspaceColor: colorForSeriesKey(ws),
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

/** Build per-model usage & spend breakdown from true `flow_run_model_usage` rows with optional slice-by attribution shares. */
export function buildModelSpendBreakdown(
  runs: readonly EnrichedFlowRun[],
  sliceBy: SliceDimension = 'off',
): ModelSpendRow[] {
  const map = new Map<
    string,
    {
      model: string
      runIds: Set<string>
      tokens: number
      costUsd: number
      sliceSpend: Map<string, { label: string; costUsd: number }>
    }
  >()

  const effectiveSlice = sliceBy === 'model' ? 'off' : sliceBy

  const recordSlice = (
    cur: { sliceSpend: Map<string, { label: string; costUsd: number }> },
    run: EnrichedFlowRun,
    usageHarness: string | null,
    costUsd: number,
  ) => {
    if (effectiveSlice === 'off') return
    const sliceKey =
      effectiveSlice === 'workspace'
        ? run.workspaceKey
        : effectiveSlice === 'repo'
          ? (run.repoSlug ?? 'unscoped')
          : effectiveSlice === 'ownership'
            ? run.ownerType
            : effectiveSlice === 'harness'
              ? (normalizeHarnessName(usageHarness) ?? run.harness ?? 'unrecorded')
              : run.flowName
    const sliceLabel =
      effectiveSlice === 'repo'
        ? run.repoLabel
        : effectiveSlice === 'ownership'
          ? sliceKey === 'team'
            ? 'Team (Autonomous)'
            : 'Individual (Steered)'
          : effectiveSlice === 'harness'
            ? formatHarnessLabel(sliceKey)
            : sliceKey
    const prev = cur.sliceSpend.get(sliceKey)
    if (prev) {
      prev.costUsd += costUsd
    } else {
      cur.sliceSpend.set(sliceKey, { label: sliceLabel, costUsd })
    }
  }

  for (const run of runs) {
    if (run.modelUsage.length > 0) {
      for (const u of run.modelUsage) {
        const key = shortModelName(u.model) || 'unrecorded'
        let cur = map.get(key)
        if (!cur) {
          cur = { model: key, runIds: new Set(), tokens: 0, costUsd: 0, sliceSpend: new Map() }
          map.set(key, cur)
        }
        const uCost = u.costUsdMicros / 1_000_000
        const uTok = u.tokensInput + u.tokensOutput + u.tokensCached
        cur.runIds.add(run.id)
        cur.tokens += uTok
        cur.costUsd += uCost
        recordSlice(cur, run, u.harness, uCost)
      }
      continue
    }

    const key = run.models[0] ? shortModelName(run.models[0]) : 'unrecorded'
    let cur = map.get(key)
    if (!cur) {
      cur = { model: key, runIds: new Set(), tokens: 0, costUsd: 0, sliceSpend: new Map() }
      map.set(key, cur)
    }
    cur.runIds.add(run.id)
    cur.tokens += run.tokens
    cur.costUsd += run.costUsd
    recordSlice(cur, run, run.harness, run.costUsd)
  }

  const raw = [...map.values()]
    .map((r) => ({ ...r, runs: r.runIds.size }))
    .sort((a, b) => b.costUsd - a.costUsd || b.runs - a.runs)
  const totalSpend = Math.max(
    0.0001,
    raw.reduce((sum, r) => sum + r.costUsd, 0),
  )

  const usedModelColors = new Set<string>()
  return raw.map((row) => {
    const rowSpend = Math.max(0.0001, row.costUsd)
    const bySlice = [...row.sliceSpend.entries()]
      .filter(([, s]) => s.costUsd > 0)
      .sort((a, b) => b[1].costUsd - a[1].costUsd)
      .map(([sliceKey, s]) => ({
        key: sliceKey,
        label: s.label,
        color: colorForSeriesKey(sliceKey),
        costUsd: s.costUsd,
        sharePct: Math.min(100, (s.costUsd / rowSpend) * 100),
      }))

    let modelColor: string
    if (row.model === 'unrecorded') {
      modelColor = OTHER_SERIES_COLOR
    } else {
      const preferred = colorForSeriesKey(row.model)
      modelColor = usedModelColors.has(preferred)
        ? (CATEGORICAL_COLORS.find((c) => !usedModelColors.has(c)) ?? preferred)
        : preferred
      usedModelColors.add(modelColor)
    }

    return {
      model: row.model,
      color: modelColor,
      runs: row.runs,
      tokens: row.tokens,
      costUsd: row.costUsd,
      avgCostPerRun: row.costUsd > 0 && row.runs > 0 ? row.costUsd / row.runs : null,
      sharePct: row.costUsd > 0 ? Math.min(100, (row.costUsd / totalSpend) * 100) : 0,
      bySlice,
    }
  })
}

/** Format an ISO timestamp as compact relative age (`3h ago`, `4d ago`, `Nov 12`). */
export function formatRelativeAge(iso: string): string {
  const ts = Date.parse(iso)
  if (Number.isNaN(ts)) return iso.slice(0, 10)
  const diffMs = Math.max(0, Date.now() - ts)
  const mins = Math.floor(diffMs / 60_000)
  if (mins < 60) return `${Math.max(1, mins)}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 48) return `${hrs}h ago`
  const days = Math.floor(hrs / 24)
  if (days < 30) return `${days}d ago`
  return iso.slice(0, 10)
}

/**
 * Roll up flow runs into Work Items grouped by `issue` (default), `pr`, `branch`, or ungrouped `run`,
 * collapsing consecutive runs into flow chains and flagging big-spender cost outliers.
 */
export function buildWorkItems(
  runs: readonly EnrichedFlowRun[],
  groupBy: WorkItemGroupBy = 'issue',
): WorkItemsSummary {
  const grouped = new Map<string, { type: WorkItem['type']; runs: EnrichedFlowRun[] }>()

  for (const run of runs) {
    let key: string
    let type: WorkItem['type']
    if (groupBy === 'run') {
      key = `run:${run.id}`
      type = run.issueRef ? 'issue' : run.prUrl ? 'pr' : run.branchName ? 'branch' : 'orphan'
    } else if (groupBy === 'pr') {
      if (run.prUrl) {
        key = `pr:${run.prUrl}`
        type = 'pr'
      } else if (run.branchName) {
        key = `branch:${run.workspaceKey}:${run.branchName}`
        type = 'branch'
      } else if (run.issueRef) {
        key = run.issueRef
        type = 'issue'
      } else {
        key = `orphan:${run.id}`
        type = 'orphan'
      }
    } else if (groupBy === 'branch') {
      if (run.branchName) {
        key = `branch:${run.workspaceKey}:${run.branchName}`
        type = 'branch'
      } else if (run.prUrl) {
        key = `pr:${run.prUrl}`
        type = 'pr'
      } else if (run.issueRef) {
        key = run.issueRef
        type = 'issue'
      } else {
        key = `orphan:${run.id}`
        type = 'orphan'
      }
    } else {
      // Default: group by Issue, falling back cleanly for unplanned PR / branch / unlinked runs.
      if (run.issueRef) {
        key = run.issueRef
        type = 'issue'
      } else if (run.prUrl) {
        key = `pr:${run.prUrl}`
        type = 'pr'
      } else if (run.branchName) {
        key = `branch:${run.workspaceKey}:${run.branchName}`
        type = 'branch'
      } else {
        key = `orphan:${run.id}`
        type = 'orphan'
      }
    }
    const existing = grouped.get(key)
    if (existing) {
      existing.runs.push(run)
    } else {
      grouped.set(key, { type, runs: [run] })
    }
  }

  const items: WorkItem[] = []
  for (const [key, group] of grouped.entries()) {
    const ordered = [...group.runs].sort((a, b) => a.startedAt.localeCompare(b.startedAt))
    const latest = ordered.at(-1)!
    const withPr = ordered.find((r) => r.prUrl) ?? null
    const withTitle = ordered.find((r) => r.prTitle) ?? null
    const withBranch = ordered.find((r) => r.branchName) ?? null
    const withIssue = ordered.find((r) => r.issueRef) ?? null

    // Collapse consecutive identical flow runs into chain steps (`autospec ×2`) and count retries.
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

    // Deduplicate PR LOC by unique PR URL so multi-run tickets pointing at one PR don't multiply LOC.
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

      if (r.prUrl) {
        if (!seenPrUrls.has(r.prUrl)) {
          seenPrUrls.add(r.prUrl)
          linesAdded += r.linesAdded
          linesDeleted += r.linesDeleted
        }
      } else {
        linesAdded += r.linesAdded
        linesDeleted += r.linesDeleted
      }
    }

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
    items.push({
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
    })
  }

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

function parseMetricsJsonSafe(raw: string | null): Record<string, unknown> {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function formatRepoShortLabel(slug: string): string {
  const parts = slug.split('--')
  if (parts.length >= 3) return `${parts[1]}/${parts.slice(2).join('--')}`
  return slug
}

function toBucketKey(iso: string, granularity: MetricsGranularity): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10)
  const y = d.getUTCFullYear()
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  if (granularity === 'year') return `${y}-01-01`
  if (granularity === 'month') return `${y}-${m}-01`
  const day = d.getUTCDay()
  const diffToMonday = day === 0 ? -6 : 1 - day
  const monday = new Date(Date.UTC(y, d.getUTCMonth(), d.getUTCDate() + diffToMonday))
  return monday.toISOString().slice(0, 10)
}
