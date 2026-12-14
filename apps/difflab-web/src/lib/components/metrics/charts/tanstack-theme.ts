import {
  d3Curve,
  type ChartAxisPresentationOptions,
  type ChartLinearGradient,
  type ChartTheme,
} from '@tanstack/charts'
import { curveMonotoneX } from 'd3-shape'
import type { MetricsGranularity } from 'difflab-db'
import { CATEGORICAL_COLORS, fmtBucketLabel } from '$lib/metrics/view-models.js'

// Constants -------------------------------------------------------------------
/** Shared Difflab TanStack Charts theme backed by CSS custom properties for instant light/dark parity. */
export const DIFFLAB_CHART_THEME: ChartTheme = {
  foreground: 'var(--foreground)',
  muted: 'var(--muted-foreground)',
  grid: 'var(--border)',
  background: 'transparent',
  palette: CATEGORICAL_COLORS,
  focusRing: false,
}

/** Smooth horizontal monotone curve matching Difflab's hero trend aesthetics. */
export const MONOTONE_CURVE = d3Curve(curveMonotoneX)

/** Compact plot margins for the 2×3 hero trend cards (zero wasted chrome). */
export const HERO_CHART_MARGIN = {
  top: 10,
  right: 12,
  bottom: 24,
  left: 12,
} as const

/** Subtle hairline baseline matching the hero card divider tone. */
export const HERO_BASELINE_STYLE = {
  stroke: 'var(--border)',
  strokeOpacity: 0.45,
  strokeWidth: 1,
} as const

/** Shared vertical dashed hover guide style. */
export const HERO_CROSSHAIR_STYLE = {
  stroke: 'var(--muted-foreground)',
  strokeOpacity: 0.5,
  strokeWidth: 1,
  strokeDasharray: '2 3',
} as const

// API -------------------------------------------------------------------------
/** Build a vertical top-to-bottom linear gradient definition for hero area fills. */
export function buildVerticalAreaGradient(
  id: string,
  color: string,
  topOpacity = 0.18,
  bottomOpacity = 0,
): ChartLinearGradient {
  return {
    id,
    type: 'linear',
    x1: 0,
    y1: 0,
    x2: 0,
    y2: 1,
    stops: [
      { offset: 0, color, opacity: topOpacity },
      { offset: 1, color, opacity: bottomOpacity },
    ],
  }
}

/** Pick sparse first / middle / last bucket keys so x-axis date labels stay uncluttered. */
export function selectSparseBucketTicks(bucketKeys: readonly string[]): string[] {
  const n = bucketKeys.length
  if (n <= 3) return [...bucketKeys]
  const mid = Math.floor((n - 1) / 2)
  const first = bucketKeys[0]
  const middle = bucketKeys[mid]
  const last = bucketKeys[n - 1]
  return [first, middle, last].filter(
    (v, i, arr): v is string => Boolean(v) && arr.indexOf(v) === i,
  )
}

/** Build the standard minimal bottom X-axis presentation for hero trend charts. */
export function buildHeroXAxis(
  bucketKeys: readonly string[],
  granularity: MetricsGranularity,
  isBand = false,
): ChartAxisPresentationOptions<string> {
  const ticks = selectSparseBucketTicks(bucketKeys)
  return {
    line: HERO_BASELINE_STYLE,
    ticks: {
      values: ticks,
      line: false,
      padding: 8,
      format: (value) => fmtBucketLabel(String(value), granularity),
    },
    tickLabels: {
      fontSize: 10,
      opacity: 0.75,
      anchor: isBand
        ? 'middle'
        : (ctx) => {
            if (ticks.length <= 1) return 'middle'
            if (ctx.index === 0) return 'start'
            if (ctx.index === ticks.length - 1) return 'end'
            return 'middle'
          },
    },
  }
}

/** Build log10(x + 1) coordinate matching Difflab's work-item spend charts. */
export function toCostLog(costUsd: number): number {
  return Math.log10(Math.max(0, costUsd) + 1)
}
