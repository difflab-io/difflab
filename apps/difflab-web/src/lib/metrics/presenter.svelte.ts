import type { MetricsApiPayload } from '$lib/server/api/services/metrics/index.js'
import {
  bucketLaborSaved,
  buildChildSeries,
  buildModelSpendBreakdown,
  buildWorkItems,
  colorForSeriesKey,
  computeDiffBlocks,
  computePeriodDelta,
  enrichFlowRuns,
  fmtCurrency,
  fmtInt,
  formatDurationMs,
  median,
  niceMax,
  SEMANTIC_COLORS,
  type ChildSeriesSummary,
  type MetricDelta,
  type ModelSpendRow,
  type SliceDimension,
  type WorkItem,
  type WorkItemChurnBand,
  type WorkItemGroupBy,
  type WorkItemsSummary,
} from './view-models.js'
import { hydrateIdentityCatalog } from './identity.js'

// Constants -------------------------------------------------------------------
/** Shared SVG geometry for the 2×3 hero trend charts. */
export const HERO_CHART_GEOMETRY = {
  width: 440,
  height: 176,
  margin: { t: 12, r: 14, b: 24, l: 14 },
  plotWidth: 440 - 14 - 14,
  plotHeight: 176 - 12 - 24,
} as const

/** Shared SVG geometry for the cross-slice efficiency quadrant scatter. */
export const EFFICIENCY_SCATTER_GEOMETRY = {
  width: 760,
  height: 290,
  margin: { t: 22, r: 28, b: 32, l: 54 },
  plotWidth: 760 - 54 - 28,
  plotHeight: 290 - 22 - 32,
} as const

/** Shared SVG geometry for the work-item spend strip plot. */
export const STRIP_PLOT_GEOMETRY = {
  width: 720,
  height: 96,
  margin: { t: 18, r: 22, b: 24, l: 22 },
  plotWidth: 720 - 22 - 22,
} as const

/** Shared SVG geometry for the work-item ROI quadrant chart. */
export const ROI_QUADRANT_GEOMETRY = {
  width: 440,
  height: 216,
  margin: { t: 14, r: 18, b: 28, l: 48 },
  plotWidth: 440 - 48 - 18,
  plotHeight: 216 - 14 - 28,
} as const

/** Shared SVG geometry for the work-item churn-vs-cost run-band chart. */
export const CHURN_BAND_GEOMETRY = {
  width: 440,
  height: 216,
  margin: { t: 14, r: 18, b: 28, l: 64 },
  plotWidth: 440 - 64 - 18,
  plotHeight: 216 - 14 - 28,
} as const

/** Ordered churn bands rendered on the Y-axis of the churn-vs-cost chart. */
export const WORK_ITEM_CHURN_BANDS: ReadonlyArray<{ id: WorkItemChurnBand; label: string }> = [
  { id: '6+', label: '6+ runs' },
  { id: '4-5', label: '4–5 runs' },
  { id: '2-3', label: '2–3 runs' },
  { id: '1', label: '1 run' },
]

/** Grouping selector options for the Data tab. */
export const WORK_ITEM_GROUP_OPTIONS: ReadonlyArray<{
  value: WorkItemGroupBy
  label: string
  menuLabel: string
}> = [
  { value: 'issue', label: 'Issues', menuLabel: 'Issues' },
  { value: 'pr', label: 'PRs', menuLabel: 'Pull Requests' },
  { value: 'branch', label: 'Branches', menuLabel: 'Branches' },
  { value: 'run', label: 'Runs', menuLabel: 'Runs' },
]

// Types -----------------------------------------------------------------------
/** Context props supplied by a route to `MetricsAnalyticsPresenter`. */
export type MetricsAnalyticsSource = {
  readonly metrics: MetricsApiPayload
  readonly owner: string
  readonly workspaceKey: string | null
  readonly repoFilter: string | null
  readonly fromDate: string
  readonly toDate: string
  readonly ownerType: 'user' | 'team' | null
  readonly executorType: 'human' | 'bot' | null
  readonly mine: boolean
  readonly harness: string | null
  readonly model: string | null
  readonly initialSlice: SliceDimension
}

/** Sortable columns in the cross-slice breakdown table. */
export type SliceBreakdownSortColumn = 'runs' | 'spend' | 'prs' | 'saved' | 'defect' | 'loc'

/** Status filter mode for the Data tab table. */
export type WorkTabStatusFilter = 'all' | 'outliers' | 'bugs' | 'failed'

/** Sortable columns in the Data tab work-items table. */
export type WorkTabSortColumn = 'cost' | 'runs' | 'loc' | 'duration' | 'defects' | 'recent'

/** Per-flow cost share row displayed in the WorkItemDetailDrawer. */
export type FlowCostShareRow = {
  flowName: string
  color: string
  costUsd: number
  pct: number
}

/** Positioned bar geometry for one slice in a grouped Defect Rate bucket. */
export type DefectBarItem = {
  readonly key: string
  readonly label: string
  readonly color: string
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
  readonly rate: number
  readonly defects: number
  readonly prs: number
}

/** Reactive props source supplied to `MetricsWorkChartsPresenter`. */
export type WorkChartsSource = {
  readonly summary: WorkItemsSummary
  readonly sliceBy: SliceDimension
  readonly hoveredSeries: string | null
  readonly onHoverSeries?: (key: string | null) => void
}

/** Reactive props source supplied to `MetricsDataPresenter`. */
export type MetricsDataSource = {
  readonly metrics: MetricsApiPayload
  readonly initialWorkKey: string | null
}

// API -------------------------------------------------------------------------
/**
 * Reactive Svelte 5 presenter owning all Analytics tab view models, SVG scales,
 * slice availability, sort order, and URL builders so chart components remain presentation-only.
 */
export class MetricsAnalyticsPresenter {
  private readonly getSource: () => MetricsAnalyticsSource
  private lastInitialSlice: SliceDimension

  showFormula = $state(false)
  sliceBy = $state<SliceDimension>('off')
  costUnit = $state<'usd' | 'tokens'>('usd')
  laborUnit = $state<'hours' | 'usd'>('hours')
  scatterPreset = $state<'spend_prs' | 'loc_defect'>('spend_prs')
  hoveredSeries = $state<string | null>(null)
  hoveredBucketIdx = $state<number | null>(null)
  sortCol = $state<SliceBreakdownSortColumn>('runs')
  sortDir = $state<'desc' | 'asc'>('desc')
  selectedWorkItem = $state<WorkItem | null>(null)

  constructor(getSource: () => MetricsAnalyticsSource) {
    this.getSource = getSource
    const initial = getSource()
    hydrateIdentityCatalog(initial.metrics.catalog)
    this.lastInitialSlice = initial.initialSlice ?? 'off'
    if (this.lastInitialSlice !== 'off') {
      this.sliceBy = this.lastInitialSlice
    }
  }

  /** Current route source snapshot. */
  get source(): MetricsAnalyticsSource {
    return this.getSource()
  }

  /** Active metrics API payload. */
  get metrics(): MetricsApiPayload {
    const m = this.getSource().metrics
    hydrateIdentityCatalog(m.catalog)
    return m
  }

  readonly bucketKeys = $derived.by(() => this.metrics.buckets.map((b) => b.bucketStart))

  readonly workspaceChildren = $derived.by(() =>
    this.source.workspaceKey || this.source.repoFilter
      ? []
      : buildChildSeries(
          this.metrics.recentRuns,
          this.bucketKeys,
          this.metrics.granularity,
          'workspace',
          this.metrics.laborSaved.formula,
        ),
  )

  readonly repoChildren = $derived.by(() =>
    this.source.repoFilter
      ? []
      : buildChildSeries(
          this.metrics.recentRuns,
          this.bucketKeys,
          this.metrics.granularity,
          'repo',
          this.metrics.laborSaved.formula,
        ),
  )

  readonly flowChildren = $derived.by(() =>
    buildChildSeries(
      this.metrics.recentRuns,
      this.bucketKeys,
      this.metrics.granularity,
      'flow',
      this.metrics.laborSaved.formula,
      this.metrics.modelUsage,
    ),
  )

  readonly ownershipChildren = $derived.by(() =>
    buildChildSeries(
      this.metrics.recentRuns,
      this.bucketKeys,
      this.metrics.granularity,
      'ownership',
      this.metrics.laborSaved.formula,
      this.metrics.modelUsage,
    ),
  )

  readonly harnessChildren = $derived.by(() =>
    buildChildSeries(
      this.metrics.recentRuns,
      this.bucketKeys,
      this.metrics.granularity,
      'harness',
      this.metrics.laborSaved.formula,
      this.metrics.modelUsage,
    ),
  )

  readonly modelChildren = $derived.by(() =>
    buildChildSeries(
      this.metrics.recentRuns,
      this.bucketKeys,
      this.metrics.granularity,
      'model',
      this.metrics.laborSaved.formula,
      this.metrics.modelUsage,
    ),
  )

  readonly canSliceWorkspace = $derived.by(
    () =>
      !this.source.workspaceKey && !this.source.repoFilter && this.workspaceChildren.length >= 2,
  )
  readonly canSliceRepo = $derived.by(
    () => !this.source.repoFilter && this.repoChildren.length >= 2,
  )
  readonly canSliceFlow = $derived.by(() => this.flowChildren.length >= 1)
  readonly canSliceOwnership = $derived.by(() => this.ownershipChildren.length >= 1)
  readonly canSliceHarness = $derived.by(() =>
    this.harnessChildren.some((c) => c.key !== 'unrecorded'),
  )
  readonly canSliceModel = $derived.by(() => this.modelChildren.some((c) => c.key !== 'unrecorded'))

  readonly effectiveSliceBy = $derived.by<SliceDimension>(() => {
    if (this.sliceBy === 'workspace' && this.canSliceWorkspace) return 'workspace'
    if (this.sliceBy === 'repo' && this.canSliceRepo) return 'repo'
    if (this.sliceBy === 'flow' && this.canSliceFlow) return 'flow'
    if (this.sliceBy === 'ownership' && this.canSliceOwnership) return 'ownership'
    if (this.sliceBy === 'harness' && this.canSliceHarness) return 'harness'
    if (this.sliceBy === 'model' && this.canSliceModel) return 'model'
    return 'off'
  })

  readonly sliceSelectItems = $derived.by(() => {
    const items: Array<{ value: SliceDimension; label: string }> = [{ value: 'off', label: 'All' }]
    if (this.canSliceWorkspace) items.push({ value: 'workspace', label: 'Workspace' })
    if (this.canSliceRepo) items.push({ value: 'repo', label: 'Repo' })
    if (this.canSliceFlow) items.push({ value: 'flow', label: 'Flow' })
    if (this.canSliceOwnership) items.push({ value: 'ownership', label: 'Ownership' })
    if (this.canSliceHarness) items.push({ value: 'harness', label: 'Harness' })
    if (this.canSliceModel) items.push({ value: 'model', label: 'Model' })
    return items
  })

  readonly childGroupBy = $derived.by<
    'workspace' | 'repo' | 'flow' | 'ownership' | 'harness' | 'model'
  >(() => {
    if (this.effectiveSliceBy !== 'off') return this.effectiveSliceBy
    return this.source.workspaceKey ? 'repo' : 'workspace'
  })

  readonly childGroupLabel = $derived.by(() => {
    switch (this.childGroupBy) {
      case 'flow':
        return 'Flow'
      case 'ownership':
        return 'Ownership'
      case 'harness':
        return 'Harness'
      case 'model':
        return 'Model'
      case 'repo':
        return 'Repository'
      default:
        return 'Workspace'
    }
  })

  readonly children = $derived.by<ChildSeriesSummary[]>(() => {
    switch (this.childGroupBy) {
      case 'flow':
        return this.flowChildren
      case 'ownership':
        return this.ownershipChildren
      case 'harness':
        return this.harnessChildren
      case 'model':
        return this.modelChildren
      case 'repo':
        return this.repoChildren
      default:
        return this.workspaceChildren
    }
  })

  readonly hasMultipleChildren = $derived.by(() => this.children.length >= 2)

  readonly effectiveSeriesMode = $derived.by<'aggregate' | 'children'>(() =>
    this.effectiveSliceBy !== 'off' && this.children.length >= 1 ? 'children' : 'aggregate',
  )

  readonly enrichedRuns = $derived.by(() =>
    enrichFlowRuns(this.metrics.recentRuns, this.metrics.modelUsage),
  )

  readonly workItemsSummary = $derived.by(() => buildWorkItems(this.enrichedRuns))

  readonly totalTokens = $derived.by(
    () =>
      this.metrics.totals.tokensInput +
      this.metrics.totals.tokensOutput +
      this.metrics.totals.tokensCached,
  )

  readonly totalSpendUsd = $derived.by(() => this.metrics.totals.costUsdMicros / 1_000_000)

  readonly hasUsage = $derived.by(
    () => this.totalTokens > 0 || this.metrics.totals.costUsdMicros > 0,
  )

  readonly hasForgePrData = $derived.by(
    () =>
      this.metrics.totals.prsMerged > 0 ||
      this.metrics.totals.linesAdded > 0 ||
      this.metrics.totals.linesDeleted > 0,
  )

  readonly hasBugData = $derived.by(
    () => this.metrics.totals.bugsTracked > 0 || this.metrics.totals.defectsCaused > 0,
  )

  readonly totalDiffBlocks = $derived.by(() =>
    computeDiffBlocks(this.metrics.totals.linesAdded, this.metrics.totals.linesDeleted, 5),
  )

  readonly latestBucket = $derived.by(() => this.metrics.buckets.at(-1) ?? null)
  readonly prevBucket = $derived.by(() =>
    this.metrics.buckets.length >= 2 ? (this.metrics.buckets.at(-2) ?? null) : null,
  )

  readonly flowsDelta = $derived.by(() =>
    this.latestBucket && this.prevBucket
      ? computePeriodDelta(
          this.latestBucket.counters.succeeded,
          this.prevBucket.counters.succeeded,
          'up-good',
        )
      : null,
  )

  readonly prsDelta = $derived.by(() =>
    this.latestBucket && this.prevBucket
      ? computePeriodDelta(
          this.latestBucket.counters.prsMerged,
          this.prevBucket.counters.prsMerged,
          'up-good',
        )
      : null,
  )

  readonly spendDelta = $derived.by(() =>
    this.latestBucket && this.prevBucket
      ? computePeriodDelta(
          this.latestBucket.counters.costUsdMicros,
          this.prevBucket.counters.costUsdMicros,
          'up-bad',
        )
      : null,
  )

  readonly laborDelta = $derived.by(() => {
    if (!this.latestBucket || !this.prevBucket) return null
    const cur = bucketLaborSaved(this.latestBucket, this.metrics.laborSaved.formula).hours
    const prev = bucketLaborSaved(this.prevBucket, this.metrics.laborSaved.formula).hours
    return computePeriodDelta(cur, prev, 'up-good')
  })

  readonly defectDelta = $derived.by(() => {
    if (!this.latestBucket || !this.prevBucket) return null
    const cur =
      this.latestBucket.counters.prsMerged > 0
        ? Math.min(
            1,
            this.latestBucket.counters.defectsCaused / this.latestBucket.counters.prsMerged,
          )
        : 0
    const prev =
      this.prevBucket.counters.prsMerged > 0
        ? Math.min(1, this.prevBucket.counters.defectsCaused / this.prevBucket.counters.prsMerged)
        : 0
    return computePeriodDelta(cur, prev, 'up-bad')
  })

  readonly bucketLaborSeries = $derived.by(() =>
    this.metrics.buckets.map((b) => bucketLaborSaved(b, this.metrics.laborSaved.formula)),
  )

  readonly bucketCumulativeLabor = $derived.by(() => {
    let accHours = 0
    let accUsd = 0
    return this.bucketLaborSeries.map((item) => {
      accHours = Math.round((accHours + item.hours) * 10) / 10
      accUsd += item.usd
      return { hours: accHours, usd: accUsd }
    })
  })

  readonly bucketDefectRates = $derived.by(() =>
    this.metrics.buckets.map((b) =>
      b.counters.prsMerged > 0
        ? Math.min(100, (b.counters.defectsCaused / b.counters.prsMerged) * 100)
        : 0,
    ),
  )

  readonly maxFlows = $derived.by(() =>
    Math.max(1, ...this.metrics.buckets.map((b) => b.counters.runs)),
  )

  readonly maxCost = $derived.by(() =>
    Math.max(
      1,
      ...this.metrics.buckets.map((b) =>
        this.costUnit === 'usd'
          ? b.counters.costUsdMicros / 1_000_000
          : b.counters.tokensInput + b.counters.tokensOutput + b.counters.tokensCached,
      ),
    ),
  )

  readonly maxLaborCum = $derived.by(() =>
    Math.max(
      1,
      ...this.bucketCumulativeLabor.map((l) => (this.laborUnit === 'hours' ? l.hours : l.usd)),
    ),
  )

  readonly maxDefectPct = $derived.by(() => {
    const childBucketRates: number[] = []
    if (this.effectiveSeriesMode === 'children') {
      for (const child of this.children) {
        for (const bucket of this.metrics.buckets) {
          const cb = child.byBucket[bucket.bucketStart]
          if (cb && cb.prsMerged > 0) {
            childBucketRates.push(Math.min(100, (cb.defectsCaused / cb.prsMerged) * 100))
          }
        }
      }
    }
    return Math.min(100, Math.max(20, ...this.bucketDefectRates, ...childBucketRates))
  })

  readonly maxPrs = $derived.by(() =>
    Math.max(
      1,
      ...this.metrics.buckets.map((b) =>
        b.counters.prsMerged > 0 ? b.counters.prsMerged : (b.counters.custom.prsLinked ?? 0),
      ),
    ),
  )

  readonly maxLocHalf = $derived.by(() =>
    Math.max(
      1,
      ...this.metrics.buckets.map((b) => Math.max(b.counters.linesAdded, b.counters.linesDeleted)),
    ),
  )

  readonly defectThreshY = $derived.by(() => scaleHeroY(10, this.maxDefectPct))
  readonly locZeroY = HERO_CHART_GEOMETRY.margin.t + HERO_CHART_GEOMETRY.plotHeight / 2
  readonly locDomain = $derived.by(() => Math.max(1, this.maxLocHalf * 1.1))

  readonly scatterItems = $derived.by(() => this.children.filter((c) => !c.isOther))

  readonly scatterXMax = $derived.by(() =>
    niceMax(
      Math.max(
        1,
        ...this.scatterItems.map((c) =>
          this.scatterPreset === 'spend_prs' ? c.costUsd : c.locChurn,
        ),
      ),
    ),
  )

  readonly scatterYMax = $derived.by(() =>
    niceMax(
      Math.max(
        this.scatterPreset === 'spend_prs' ? 2 : 10,
        ...this.scatterItems.map((c) =>
          this.scatterPreset === 'spend_prs' ? c.prsMerged : c.defectRate * 100,
        ),
      ),
    ),
  )

  readonly scatterMedX = $derived.by(() =>
    median(
      this.scatterItems.map((c) => (this.scatterPreset === 'spend_prs' ? c.costUsd : c.locChurn)),
    ),
  )

  readonly scatterMedY = $derived.by(() =>
    median(
      this.scatterItems.map((c) =>
        this.scatterPreset === 'spend_prs' ? c.prsMerged : c.defectRate * 100,
      ),
    ),
  )

  readonly maxScatterLoc = $derived.by(() =>
    Math.max(1, ...this.scatterItems.map((c) => c.locChurn)),
  )

  readonly scatterMedPx = $derived.by(() => this.scatterX(this.scatterMedX))
  readonly scatterMedPy = $derived.by(() => this.scatterY(this.scatterMedY))

  readonly sortedChildren = $derived.by(() => {
    const list = [...this.children]
    const mul = this.sortDir === 'desc' ? -1 : 1
    list.sort((a, b) => {
      const av =
        this.sortCol === 'runs'
          ? a.runs
          : this.sortCol === 'spend'
            ? a.costUsd
            : this.sortCol === 'prs'
              ? a.prsMerged
              : this.sortCol === 'saved'
                ? a.laborSavedHours
                : this.sortCol === 'defect'
                  ? a.defectRate
                  : a.locChurn
      const bv =
        this.sortCol === 'runs'
          ? b.runs
          : this.sortCol === 'spend'
            ? b.costUsd
            : this.sortCol === 'prs'
              ? b.prsMerged
              : this.sortCol === 'saved'
                ? b.laborSavedHours
                : this.sortCol === 'defect'
                  ? b.defectRate
                  : b.locChurn
      return (av - bv) * mul
    })
    return list
  })

  /** Reset `sliceBy` to `'off'` if scope changes invalidate the current dimension. */
  syncSliceValidity(): void {
    const nextInitial = this.source.initialSlice ?? 'off'
    if (nextInitial !== this.lastInitialSlice) {
      this.lastInitialSlice = nextInitial
      this.sliceBy = nextInitial
      this.hoveredSeries = null
    }
    if (this.sliceBy !== 'off' && this.effectiveSliceBy === 'off') {
      this.sliceBy = 'off'
    }
  }

  /** Toggle sort direction or select a new breakdown column. */
  toggleSort(col: SliceBreakdownSortColumn): void {
    if (this.sortCol === col) {
      this.sortDir = this.sortDir === 'desc' ? 'asc' : 'desc'
    } else {
      this.sortCol = col
      this.sortDir = 'desc'
    }
  }

  /** Map an X value to SVG coordinates on the efficiency scatter chart. */
  scatterX(val: number): number {
    return (
      EFFICIENCY_SCATTER_GEOMETRY.margin.l +
      (Math.max(0, val) / Math.max(1e-6, this.scatterXMax)) * EFFICIENCY_SCATTER_GEOMETRY.plotWidth
    )
  }

  /** Map a Y value to SVG coordinates on the efficiency scatter chart. */
  scatterY(val: number): number {
    return (
      EFFICIENCY_SCATTER_GEOMETRY.margin.t +
      EFFICIENCY_SCATTER_GEOMETRY.plotHeight -
      (Math.max(0, val) / Math.max(1e-6, this.scatterYMax)) * EFFICIENCY_SCATTER_GEOMETRY.plotHeight
    )
  }

  /** Compute bubble radius scaled to LOC churn on the efficiency scatter chart. */
  bubbleR(locChurn: number): number {
    return 6 + Math.sqrt(Math.max(0, locChurn) / this.maxScatterLoc) * 14
  }

  /**
   * Compute side-by-side grouped defect-rate bars for all active slices in a time bucket.
   * Uses grouped bars rather than stacked bars because defect percentages are not additive.
   */
  defectBucketBars(bucketStart: string, bucketIdx: number): DefectBarItem[] {
    const active: Array<{
      key: string
      label: string
      color: string
      rate: number
      defects: number
      prs: number
    }> = []

    for (const child of this.children) {
      const cb = child.byBucket[bucketStart]
      if (cb && cb.prsMerged > 0 && cb.defectsCaused > 0) {
        active.push({
          key: child.key,
          label: child.label,
          color: child.color,
          rate: Math.min(100, (cb.defectsCaused / cb.prsMerged) * 100),
          defects: cb.defectsCaused,
          prs: cb.prsMerged,
        })
      }
    }

    if (active.length === 0) return []

    const safeCount = Math.max(1, this.metrics.buckets.length)
    const step = HERO_CHART_GEOMETRY.plotWidth / safeCount
    const cx = HERO_CHART_GEOMETRY.margin.l + step * bucketIdx + step / 2
    const groupMaxW = Math.min(48, Math.max(12, step * 0.72))
    const gap = active.length > 1 ? 2 : 0
    const barW = Math.min(16, Math.max(4, (groupMaxW - gap * (active.length - 1)) / active.length))
    const totalW = barW * active.length + gap * (active.length - 1)
    const startX = cx - totalW / 2
    const baseY = HERO_CHART_GEOMETRY.margin.t + HERO_CHART_GEOMETRY.plotHeight

    return active.map((item, idx) => {
      const y = scaleHeroY(item.rate, this.maxDefectPct)
      return {
        ...item,
        x: startX + idx * (barW + gap),
        y,
        w: barW,
        h: Math.max(2, baseY - y),
      }
    })
  }

  /** Compute series opacity with cross-chart legend hover dimming. */
  seriesOpacity(key: string): number {
    if (!this.hoveredSeries) return 0.9
    return this.hoveredSeries === key ? 1 : 0.16
  }

  /** Build navigation URL for switching time granularity while preserving active filters. */
  buildGranularityUrl(nextGranularity: 'week' | 'month' | 'year'): string {
    const s = this.source
    const basePath = s.workspaceKey
      ? `/${encodeURIComponent(s.owner)}/${encodeURIComponent(s.workspaceKey)}/metrics`
      : `/${encodeURIComponent(s.owner)}/metrics`
    const params = new URLSearchParams()
    if (s.repoFilter) params.set('repoFilter', s.repoFilter)
    params.set('granularity', nextGranularity)
    if (s.fromDate) params.set('from', s.fromDate)
    if (s.toDate) params.set('to', s.toDate)
    if (s.ownerType) params.set('ownerType', s.ownerType)
    if (s.executorType) params.set('executorType', s.executorType)
    if (s.mine) params.set('mine', 'true')
    if (s.harness) params.set('harness', s.harness)
    if (s.model) params.set('model', s.model)
    params.set('tab', 'analytics')
    if (this.effectiveSliceBy !== 'off') params.set('slice', this.effectiveSliceBy)
    return `${basePath}?${params.toString()}`
  }

  /** Build the aggregate CSV export URL for the active scope and date range. */
  buildAggregateCsvHref(): string {
    const s = this.source
    const params = new URLSearchParams()
    if (s.workspaceKey) params.set('workspaceKey', s.workspaceKey)
    if (s.repoFilter) params.set('repoFilter', s.repoFilter)
    if (s.ownerType) params.set('ownerType', s.ownerType)
    if (s.executorType) params.set('executorType', s.executorType)
    if (s.mine) params.set('mine', 'true')
    if (s.harness) params.set('harness', s.harness)
    if (s.model) params.set('model', s.model)
    params.set('granularity', this.metrics.granularity)
    if (s.fromDate) params.set('from', s.fromDate)
    if (s.toDate) params.set('to', s.toDate)
    params.set('format', 'csv')
    return `/api/metrics?${params.toString()}`
  }

  /** Build drill-down URL when clicking a child slice chip or table row. */
  childHref(child: ChildSeriesSummary): string | null {
    if (child.isOther || this.childGroupBy === 'flow' || child.key === 'unrecorded') return null
    const s = this.source
    const params = new URLSearchParams()
    params.set('granularity', this.metrics.granularity)
    if (s.fromDate) params.set('from', s.fromDate)
    if (s.toDate) params.set('to', s.toDate)
    const base = s.workspaceKey
      ? `/${encodeURIComponent(s.owner)}/${encodeURIComponent(s.workspaceKey)}/metrics`
      : `/${encodeURIComponent(s.owner)}/metrics`
    if (this.childGroupBy === 'ownership') {
      params.set('ownerType', child.key)
      return `${base}?${params.toString()}`
    }
    if (this.childGroupBy === 'harness') {
      if (s.ownerType) params.set('ownerType', s.ownerType)
      params.set('harness', child.key)
      return `${base}?${params.toString()}`
    }
    if (this.childGroupBy === 'model') {
      if (s.ownerType) params.set('ownerType', s.ownerType)
      params.set('model', child.key)
      return `${base}?${params.toString()}`
    }
    if (this.childGroupBy === 'workspace' && !s.workspaceKey) {
      return `/${encodeURIComponent(s.owner)}/${encodeURIComponent(child.key)}/metrics?${params.toString()}`
    }
    params.set('repoFilter', child.key)
    return `${base}?${params.toString()}`
  }
}

/**
 * Reactive Svelte 5 presenter owning work-item strip, ROI quadrant, and churn-band scales,
 * hover highlighting, and slice color mapping.
 */
export class MetricsWorkChartsPresenter {
  private readonly getSource: () => WorkChartsSource

  roiLocMode = $state<'net' | 'churn'>('net')
  hoveredItem = $state<WorkItem | null>(null)
  selectedBand = $state<WorkItemChurnBand | null>(null)

  constructor(getSource: () => WorkChartsSource) {
    this.getSource = getSource
  }

  get summary(): WorkItemsSummary {
    return this.getSource().summary
  }

  get sliceBy(): SliceDimension {
    return this.getSource().sliceBy
  }

  readonly workItems = $derived.by(() => this.summary.items)
  readonly topOutliers = $derived.by(() =>
    this.workItems.filter((w) => w.totalCostUsd > 0).slice(0, 3),
  )
  readonly maxCost = $derived.by(() =>
    niceMax(Math.max(1, ...this.workItems.map((w) => w.totalCostUsd))),
  )
  readonly stripTicks = $derived.by(() =>
    [0, 0.25, 0.5, 0.75, 1].map((t) => Math.expm1(t * Math.log1p(this.maxCost))),
  )
  readonly maxLocChurn = $derived.by(() => Math.max(1, ...this.workItems.map((w) => w.locChurn)))

  readonly roiLocBounds = $derived.by(() => {
    const vals = this.workItems.map((w) => this.roiLocVal(w))
    const rawMin = Math.min(0, ...vals)
    const rawMax = Math.max(200, ...vals)
    const maxV = niceMax(Math.max(Math.abs(rawMin), rawMax))
    return { min: rawMin < 0 ? -niceMax(Math.abs(rawMin)) : 0, max: maxV }
  })

  readonly roiP75X = $derived.by(() => this.roiX(this.summary.p75CostUsd))
  readonly roiP25Y = $derived.by(() => this.roiY(this.summary.p25Loc))

  sliceKeyForItem(item: WorkItem): string | null {
    if (this.sliceBy === 'workspace') return item.workspaceKey
    if (this.sliceBy === 'repo') return item.runs[0]?.repoSlug ?? 'unscoped'
    if (this.sliceBy === 'flow')
      return item.flowChain.at(-1)?.flowName ?? item.runs[0]?.flowName ?? null
    if (this.sliceBy === 'ownership') return item.runs[0]?.ownerType ?? 'user'
    if (this.sliceBy === 'harness') return item.runs[0]?.harness ?? 'unrecorded'
    if (this.sliceBy === 'model') return item.runs[0]?.models[0] ?? 'unrecorded'
    return null
  }

  itemColor(item: WorkItem, fallbackRetry = false): string {
    const sk = this.sliceKeyForItem(item)
    if (sk) return colorForSeriesKey(sk)
    if (fallbackRetry) {
      if (item.finalStatus === 'failed') return SEMANTIC_COLORS.neg
      const ratio = item.runCount > 0 ? item.retryCount / item.runCount : 0
      if (ratio >= 0.4) return SEMANTIC_COLORS.warn
      if (ratio > 0) return '#fbbf24'
      return SEMANTIC_COLORS.sky
    }
    if (item.finalStatus === 'success') return SEMANTIC_COLORS.pos
    if (item.finalStatus === 'partial') return SEMANTIC_COLORS.warn
    return SEMANTIC_COLORS.neg
  }

  itemDimmed(item: WorkItem): boolean {
    if (this.hoveredItem && this.hoveredItem.key !== item.key) return true
    const hoveredSeries = this.getSource().hoveredSeries
    if (hoveredSeries) {
      const sk = this.sliceKeyForItem(item)
      if (sk && sk !== hoveredSeries) return true
    }
    if (this.selectedBand && item.churnBand !== this.selectedBand) return true
    return false
  }

  handleEnter(item: WorkItem): void {
    this.hoveredItem = item
    const sk = this.sliceKeyForItem(item)
    if (sk) this.getSource().onHoverSeries?.(sk)
  }

  handleLeave(): void {
    this.hoveredItem = null
    if (this.sliceBy !== 'off') this.getSource().onHoverSeries?.(null)
  }

  logCostNorm(costUsd: number): number {
    return Math.log1p(Math.max(0, costUsd)) / Math.max(1e-6, Math.log1p(this.maxCost))
  }

  costStripX(costUsd: number): number {
    return STRIP_PLOT_GEOMETRY.margin.l + this.logCostNorm(costUsd) * STRIP_PLOT_GEOMETRY.plotWidth
  }

  roiLocVal(w: WorkItem): number {
    return this.roiLocMode === 'net' ? w.netLoc : w.locChurn
  }

  roiX(costUsd: number): number {
    return (
      ROI_QUADRANT_GEOMETRY.margin.l + this.logCostNorm(costUsd) * ROI_QUADRANT_GEOMETRY.plotWidth
    )
  }

  roiY(loc: number): number {
    const span = Math.max(1e-6, this.roiLocBounds.max - this.roiLocBounds.min)
    return (
      ROI_QUADRANT_GEOMETRY.margin.t +
      ROI_QUADRANT_GEOMETRY.plotHeight -
      ((loc - this.roiLocBounds.min) / span) * ROI_QUADRANT_GEOMETRY.plotHeight
    )
  }

  roiRadius(runCount: number): number {
    return Math.min(11, 3.6 + Math.sqrt(Math.max(1, runCount)) * 2.2)
  }

  churnX(costUsd: number): number {
    return CHURN_BAND_GEOMETRY.margin.l + this.logCostNorm(costUsd) * CHURN_BAND_GEOMETRY.plotWidth
  }

  churnBandY(band: WorkItemChurnBand): number {
    const idx = WORK_ITEM_CHURN_BANDS.findIndex((b) => b.id === band)
    const bandH = CHURN_BAND_GEOMETRY.plotHeight / WORK_ITEM_CHURN_BANDS.length
    return CHURN_BAND_GEOMETRY.margin.t + (idx < 0 ? 3 : idx) * bandH + bandH / 2
  }

  churnRadius(locChurn: number): number {
    return 3.5 + Math.sqrt(Math.max(0, locChurn) / this.maxLocChurn) * 6.5
  }

  hashJitter(key: string, span: number): number {
    let h = 2166136261
    for (let i = 0; i < key.length; i += 1) {
      h ^= key.charCodeAt(i)
      h = Math.imul(h, 16777619)
    }
    return ((Math.abs(h) % 1000) / 1000 - 0.5) * span
  }
}

/**
 * Reactive Svelte 5 presenter owning Data tab grouping, search/status filtering,
 * column sorting, row expansion, drawer selection, and CSV formatting.
 */
export class MetricsDataPresenter {
  private readonly getSource: () => MetricsDataSource

  groupBy = $state<WorkItemGroupBy>('issue')
  statusFilter = $state<WorkTabStatusFilter>('all')
  searchQuery = $state('')
  sortCol = $state<WorkTabSortColumn>('cost')
  sortDir = $state<'desc' | 'asc'>('desc')
  selectedWorkKey = $state<string | null>(null)
  expandedGroups = $state<Record<string, boolean>>({})

  constructor(getSource: () => MetricsDataSource) {
    this.getSource = getSource
    const initial = getSource()
    hydrateIdentityCatalog(initial.metrics.catalog)
    if (initial.initialWorkKey) {
      this.selectedWorkKey = initial.initialWorkKey
    }
  }

  get metrics(): MetricsApiPayload {
    const m = this.getSource().metrics
    hydrateIdentityCatalog(m.catalog)
    return m
  }

  readonly enrichedRuns = $derived.by(() =>
    enrichFlowRuns(this.metrics.recentRuns, this.metrics.modelUsage),
  )

  readonly summary = $derived.by(() => buildWorkItems(this.enrichedRuns, this.groupBy))
  readonly workItems = $derived.by(() => this.summary.items)

  readonly selectedItem = $derived.by(() =>
    this.selectedWorkKey
      ? (this.workItems.find((w) => w.key === this.selectedWorkKey) ?? null)
      : null,
  )

  readonly bugCount = $derived.by(() => this.workItems.filter((w) => w.isBug).length)
  readonly failedCount = $derived.by(
    () => this.workItems.filter((w) => w.finalStatus !== 'success').length,
  )

  readonly statusSelectItems = $derived.by(() => [
    { value: 'all', label: 'All statuses', count: null as number | null },
    { value: 'outliers', label: 'Outliers', count: this.summary.outlierCount },
    { value: 'bugs', label: 'Bugs', count: this.bugCount },
    { value: 'failed', label: 'Failed', count: this.failedCount },
  ])

  readonly activeGroupLabel = $derived.by(
    () => WORK_ITEM_GROUP_OPTIONS.find((i) => i.value === this.groupBy)?.label ?? 'Issues',
  )

  readonly filteredItems = $derived.by(() => {
    const q = this.searchQuery.trim().toLowerCase()
    const list = this.workItems.filter((item) => {
      if (this.statusFilter === 'outliers' && !item.isOutlier) return false
      if (this.statusFilter === 'bugs' && !item.isBug) return false
      if (this.statusFilter === 'failed' && item.finalStatus === 'success') return false
      if (q) {
        const hay = [
          item.displayRef,
          item.title ?? '',
          item.branchName ?? '',
          item.repoLabel,
          item.workspaceKey,
          ...item.flowChain.map((s) => s.flowName),
        ]
          .join(' ')
          .toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })

    const mul = this.sortDir === 'desc' ? -1 : 1
    list.sort((a, b) => {
      if (this.sortCol === 'recent') return a.lastRunAt.localeCompare(b.lastRunAt) * mul
      const av =
        this.sortCol === 'cost'
          ? a.totalCostUsd
          : this.sortCol === 'runs'
            ? a.runCount
            : this.sortCol === 'loc'
              ? a.locChurn
              : this.sortCol === 'duration'
                ? a.totalDurationMs
                : a.defectsCaused
      const bv =
        this.sortCol === 'cost'
          ? b.totalCostUsd
          : this.sortCol === 'runs'
            ? b.runCount
            : this.sortCol === 'loc'
              ? b.locChurn
              : this.sortCol === 'duration'
                ? b.totalDurationMs
                : b.defectsCaused
      return (av - bv) * mul || b.totalCostUsd - a.totalCostUsd
    })
    return list
  })

  toggleGroup(key: string): void {
    this.expandedGroups = { ...this.expandedGroups, [key]: !this.expandedGroups[key] }
  }

  toggleSort(col: WorkTabSortColumn): void {
    if (this.sortCol === col) {
      this.sortDir = this.sortDir === 'desc' ? 'asc' : 'desc'
    } else {
      this.sortCol = col
      this.sortDir = 'desc'
    }
  }

  clearFilters(): void {
    this.statusFilter = 'all'
    this.searchQuery = ''
  }

  /** Format the currently filtered table items into RFC 4180 CSV text. */
  buildFilteredCsv(): string {
    const headers = [
      'ref',
      'type',
      'title',
      'workspace',
      'repo',
      'flow_chain',
      'runs',
      'retries',
      'cost_usd',
      'lines_added',
      'lines_deleted',
      'duration_ms',
      'defects',
      'status',
      'outlier',
      'pr_url',
      'issue_ref',
      'last_run_at',
    ]
    const rows = [
      headers.join(','),
      ...this.filteredItems.map((item) =>
        [
          item.displayRef,
          item.type,
          item.title ?? '',
          item.workspaceKey,
          item.repoLabel,
          item.flowChain
            .map((s) => (s.count > 1 ? `${s.flowName} x${s.count}` : s.flowName))
            .join(' -> '),
          item.runCount,
          item.retryCount,
          item.totalCostUsd.toFixed(4),
          item.linesAdded,
          item.linesDeleted,
          item.totalDurationMs,
          item.defectsCaused,
          item.finalStatus,
          item.isOutlier ? 'true' : 'false',
          item.prUrl ?? '',
          item.issueRef ?? '',
          item.lastRunAt,
        ]
          .map((v) => `"${String(v).replaceAll('"', '""')}"`)
          .join(','),
      ),
    ]
    return rows.join('\n')
  }
}

/** Compute per-bucket bar geometry inside `HERO_CHART_GEOMETRY`. */
export function heroBandX(index: number, count: number): { x: number; w: number; cx: number } {
  const safeCount = Math.max(1, count)
  const step = HERO_CHART_GEOMETRY.plotWidth / safeCount
  const barW = Math.min(48, Math.max(10, step * 0.42))
  const cx = HERO_CHART_GEOMETRY.margin.l + step * index + step / 2
  return { x: cx - barW / 2, w: barW, cx }
}

/** Compute line/area X coordinate inside `HERO_CHART_GEOMETRY`. */
export function heroPointX(index: number, count: number): number {
  if (count <= 1) return HERO_CHART_GEOMETRY.margin.l + HERO_CHART_GEOMETRY.plotWidth / 2
  return HERO_CHART_GEOMETRY.margin.l + (index / (count - 1)) * HERO_CHART_GEOMETRY.plotWidth
}

/** Scale a non-negative Y value inside `HERO_CHART_GEOMETRY` (clamped within plot bounds). */
export function scaleHeroY(val: number, maxVal: number): number {
  const safeMax = Math.max(1e-6, maxVal * 1.08)
  const clamped = Math.min(safeMax, Math.max(0, val))
  return (
    HERO_CHART_GEOMETRY.margin.t +
    HERO_CHART_GEOMETRY.plotHeight -
    (clamped / safeMax) * HERO_CHART_GEOMETRY.plotHeight
  )
}

/** Return true when an X-axis tick label should be shown (sparse start / mid / end labels). */
export function shouldShowDateLabel(idx: number, total: number): boolean {
  if (total <= 4) return true
  if (idx === 0 || idx === total - 1) return true
  return idx === Math.floor((total - 1) / 2)
}

/** Return SVG `text-anchor` for a sparse X-axis tick index. */
export function dateAnchor(idx: number, total: number): 'start' | 'middle' | 'end' {
  if (total <= 1) return 'middle'
  if (idx === 0) return 'start'
  if (idx === total - 1) return 'end'
  return 'middle'
}

/** Build an SVG path for a stacked bar segment: flat seams, rounded top corners only on the cap. */
export function stackedBarPath(x: number, y: number, w: number, h: number, isTop: boolean): string {
  const safeH = Math.max(1, h)
  if (!isTop) {
    return `M${x},${y} H${x + w} V${y + safeH} H${x} Z`
  }
  const r = Math.min(2.5, w / 2, safeH)
  return `M${x},${y + safeH} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + safeH} Z`
}

/** Return direction arrow glyph for a period delta badge. */
export function deltaGlyph(delta: MetricDelta): string {
  if (delta.direction === 'up') return '↑'
  if (delta.direction === 'down') return '↓'
  return '·'
}

/** Aggregate per-flow spend breakdown rows for a single `WorkItem`. */
export function buildFlowCostBreakdown(item: WorkItem | null): FlowCostShareRow[] {
  if (!item) return []
  const byFlow = new Map<string, number>()
  for (const r of item.runs) {
    byFlow.set(r.flowName, (byFlow.get(r.flowName) ?? 0) + r.costUsd)
  }
  const total = Math.max(0.0001, item.totalCostUsd)
  return [...byFlow.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([flowName, costUsd]) => ({
      flowName,
      color: colorForSeriesKey(flowName),
      costUsd,
      pct: Math.min(100, (costUsd / total) * 100),
    }))
}

/** Build per-model spend rows for a single `WorkItem`. */
export function buildWorkItemModelRows(item: WorkItem | null): ModelSpendRow[] {
  return item ? buildModelSpendBreakdown(item.runs) : []
}

/** Build a clean Markdown summary snippet for clipboard copy from `WorkItemDetailDrawer`. */
export function buildWorkItemMarkdownSummary(item: WorkItem): string {
  const chain = item.flowChain
    .map((s) => (s.count > 1 ? `${s.flowName} ×${s.count}` : s.flowName))
    .join(' → ')
  return [
    `### ${item.displayRef}${item.title ? ` — ${item.title}` : ''}`,
    `- **Workspace:** ${item.workspaceKey} (${item.repoLabel})`,
    `- **Spend:** ${fmtCurrency(item.totalCostUsd)} across ${item.runCount} run(s) (${chain})`,
    `- **Code delta:** +${fmtInt(item.linesAdded)} / -${fmtInt(item.linesDeleted)} LOC · Duration: ${formatDurationMs(item.totalDurationMs)}`,
    item.prUrl ? `- **PR:** ${item.prUrl}` : null,
    item.issueRef ? `- **Issue:** https://linear.app/issue/${item.issueRef}` : null,
  ]
    .filter(Boolean)
    .join('\n')
}

/** Build RFC 4180 CSV export rows for all runs belonging to a single `WorkItem`. */
export function buildWorkItemRunsCsv(item: WorkItem): string {
  const headers = [
    'run_id',
    'flow_name',
    'status',
    'executor',
    'started_at',
    'duration_ms',
    'cost_usd',
    'tokens',
    'lines_added',
    'lines_deleted',
    'pr_url',
    'issue_ref',
  ]
  const csvRows = [
    headers.join(','),
    ...item.runs.map((r) =>
      [
        r.id,
        r.flowName,
        r.status,
        r.executorType,
        r.startedAt,
        r.durationMs,
        r.costUsd.toFixed(4),
        r.tokens,
        r.linesAdded,
        r.linesDeleted,
        r.prUrl ?? '',
        r.issueRef ?? '',
      ]
        .map((v) => `"${String(v).replaceAll('"', '""')}"`)
        .join(','),
    ),
  ]
  return csvRows.join('\n')
}
