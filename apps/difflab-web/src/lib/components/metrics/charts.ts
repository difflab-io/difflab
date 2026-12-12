import type { FlowRun, MetricsBucketPoint, MetricsGranularity } from 'difflab-db'

// Constants -------------------------------------------------------------------
/** Stable 7-slot categorical palette + slate "Other" slot (deliberately avoids semantic green/red). */
export const CATEGORICAL_COLORS = [
  '#38bdf8', // sky
  '#a78bfa', // violet
  '#22d3ee', // cyan
  '#f59e0b', // amber
  '#f472b6', // pink
  '#2dd4bf', // teal
  '#fb923c', // orange
] as const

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

// API -------------------------------------------------------------------------
/** Assign a deterministic categorical color to a workspace or repo key. */
export function colorForSeriesKey(key: string): string {
  if (key === '__other__') return OTHER_SERIES_COLOR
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
 * Group `recentRuns` into child workspace (at org scope) or child repo (at workspace scope)
 * summaries with per-bucket time-series, collapsing children beyond top 6 into `Other`.
 */
export function buildChildSeries(
  runs: readonly FlowRun[],
  bucketKeys: readonly string[],
  granularity: MetricsGranularity,
  groupBy: 'workspace' | 'repo',
  formula: FormulaInputs,
): ChildSeriesSummary[] {
  const map = new Map<string, ChildSeriesSummary>()

  for (const run of runs) {
    if (run.status === 'running') continue
    const rawKey =
      groupBy === 'workspace' ? (run.workspaceKey ?? 'UNSCOPED') : (run.repoSlug ?? 'unscoped')
    const label = groupBy === 'workspace' ? rawKey : formatRepoShortLabel(rawKey)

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

    const parsed = parseMetricsJsonSafe(run.metricsJson)
    const num = (k: string): number => (typeof parsed[k] === 'number' ? (parsed[k] as number) : 0)

    const prsMerged = num('prsMerged')
    const prsAutorun = num('prsAutorun')
    const linesAdded = num('linesAdded')
    const linesDeleted = num('linesDeleted')
    const bugsTracked = num('bugsTracked')
    const defectsCaused = num('defectsCaused')
    const costUsd = (run.costUsdMicros ?? 0) / 1_000_000
    const tokens = (run.tokensInput ?? 0) + (run.tokensOutput ?? 0) + (run.tokensCached ?? 0)
    const flowMin = run.status === 'succeeded' ? (formula.flowMinutes[run.flowName] ?? 15) : 0
    const locMin =
      prsAutorun > 0 ? ((linesAdded + linesDeleted) / 100) * formula.minutesPer100Loc : 0
    const savedHours = (flowMin + locMin) / 60
    const savedUsd = savedHours * formula.hourlyRateUsd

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
    entry.costUsd += costUsd
    entry.tokens += tokens
    entry.laborSavedHours += savedHours
    entry.laborSavedUsd += savedUsd
    entry.durationMs += run.durationMs ?? 0

    const bucketKey = toBucketKey(run.endedAt ?? run.startedAt, granularity)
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
    b.costUsd += costUsd
    b.tokens += tokens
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

  if (all.length <= 7) {
    return all.map(finalize)
  }

  const top = all.slice(0, 6).map(finalize)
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
