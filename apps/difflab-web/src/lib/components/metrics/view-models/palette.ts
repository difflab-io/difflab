import {
  MetricsRollupModel,
  type MetricsBucketPoint,
  type MetricsGranularity,
} from 'difflab-db/schema/metrics'
import {
  fmtCompact,
  fmtCurrency,
  fmtInt,
  formatDurationMs,
  formatRelativeAge,
  median,
  niceMax,
  quantile,
  toUtcMonthStart,
  toUtcWeekStart,
  toUtcYearStart,
} from 'utils/client'
import {
  formatHarnessLabel,
  normalizeHarnessName,
  pinnedHarnessColor,
  shortModelName,
} from '../identity.js'

export {
  fmtCompact,
  fmtCurrency,
  fmtInt,
  formatDurationMs,
  formatHarnessLabel,
  formatRelativeAge,
  median,
  niceMax,
  normalizeHarnessName,
  quantile,
  shortModelName,
}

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

/** Pinned brand and semantic series colors for core flows and ownership buckets. */
export const PINNED_SERIES_COLORS: Readonly<Record<string, string>> = {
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

/** Org-configurable formulaic labor-saved inputs shared by chart view models. */
export type FormulaInputs = {
  hourlyRateUsd: number
  flowMinutes: Record<string, number>
  minutesPer100Loc: number
}

// API -------------------------------------------------------------------------
/** Assign a deterministic categorical color to a workspace, repo, model, flow, or harness key. */
export function colorForSeriesKey(key: string, dimension?: SliceDimension): string {
  if (key === '__other__' || key === 'unrecorded') return OTHER_SERIES_COLOR
  if (dimension === 'harness') {
    const harnessColor = pinnedHarnessColor(key)
    if (harnessColor) return harnessColor
  } else if (!dimension || dimension === 'flow' || dimension === 'ownership') {
    const pinned = PINNED_SERIES_COLORS[key.toLowerCase()]
    if (pinned) return pinned
  }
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

/** Generate evenly spaced Y-axis ticks from `0` to `max`. */
export function buildTicks(max: number, count = 4): number[] {
  const safeMax = niceMax(max)
  const step = safeMax / count
  return Array.from({ length: count + 1 }, (_, i) => i * step)
}

/** Compute estimated labor saved (hours & USD) for a single `MetricsBucketPoint` via `MetricsRollupModel`. */
export function bucketLaborSaved(
  bucket: MetricsBucketPoint,
  formula: FormulaInputs,
): { hours: number; usd: number } {
  return MetricsRollupModel.computeBucketLaborSaved(bucket, formula)
}

/** Shorten a canonical `owner--repo` slug to `owner/repo` for compact labels. */
export function formatRepoShortLabel(slug: string): string {
  const parts = slug.split('--')
  if (parts.length >= 3) return `${parts[1]}/${parts.slice(2).join('--')}`
  return slug
}

/** Map an ISO timestamp onto its UTC bucket start key via `utils/datex`. */
export function toBucketKey(iso: string, granularity: MetricsGranularity): string {
  if (granularity === 'year') return toUtcYearStart(iso)
  if (granularity === 'month') return toUtcMonthStart(iso)
  return toUtcWeekStart(iso)
}
