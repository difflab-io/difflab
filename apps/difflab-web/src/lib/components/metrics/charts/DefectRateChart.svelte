<!-- Hero defect-rate chart with >10% target danger zone, unsliced trend + bug ticks, and sliced grouped bars via TanStack Charts. -->
<script lang="ts">
  import { areaY, barY, defineChart, dot, lineY, ruleX, ruleY } from '@tanstack/charts'
  import { group } from '@tanstack/charts/group'
  import { decorative } from '@tanstack/charts/mark/decorative'
  import { scaleBand } from '@tanstack/charts/scales/band'
  import { scaleLinear } from '@tanstack/charts/scales/linear'
  import { scalePoint } from '@tanstack/charts/scales/point'
  import { Chart } from '@tanstack/charts/svelte'
  import { fmtBucketLabel, SEMANTIC_COLORS, type MetricDelta } from '$lib/metrics/view-models.js'
  import { deltaGlyph, type MetricsAnalyticsPresenter } from '$lib/metrics/presenter.svelte.js'
  import { metricsStyles } from '../styles.js'
  import {
    buildHeroXAxis,
    DIFFLAB_CHART_THEME,
    HERO_CHART_MARGIN,
    HERO_CROSSHAIR_STYLE,
    MONOTONE_CURVE,
  } from './tanstack-theme.js'

  type Props = {
    presenter: MetricsAnalyticsPresenter
  }

  type DefectPointRow = {
    bucket: string
    idx: number
    rate: number
    bugsTracked: number
    bugBarVal: number
  }

  type DefectSliceRow = {
    bucket: string
    idx: number
    seriesKey: string
    label: string
    color: string
    rate: number
    defects: number
    prs: number
  }

  let { presenter }: Props = $props()

  function deltaClass(delta: MetricDelta): string {
    if (delta.tone === 'pos') return metricsStyles.deltaPos
    if (delta.tone === 'neg') return metricsStyles.deltaNeg
    return metricsStyles.deltaNeutral
  }

  const bucketKeys = $derived(presenter.metrics.buckets.map((b) => b.bucketStart))

  const aggRows = $derived<DefectPointRow[]>(
    presenter.metrics.buckets.map((b, idx) => ({
      bucket: b.bucketStart,
      idx,
      rate: presenter.bucketDefectRates[idx] ?? 0,
      bugsTracked: b.counters.bugsTracked,
      bugBarVal:
        b.counters.bugsTracked > 0
          ? Math.min(
              presenter.maxDefectPct * 0.14,
              (0.03 + b.counters.bugsTracked * 0.025) * presenter.maxDefectPct,
            )
          : 0,
    })),
  )

  const sliceRows = $derived.by<DefectSliceRow[]>(() => {
    if (presenter.effectiveSeriesMode !== 'children') return []
    const rows: DefectSliceRow[] = []
    for (let idx = 0; idx < presenter.metrics.buckets.length; idx++) {
      const bucket = presenter.metrics.buckets[idx]!
      const bars = presenter.defectBucketBars(bucket.bucketStart)
      for (const bar of bars) {
        rows.push({
          bucket: bucket.bucketStart,
          idx,
          seriesKey: bar.key,
          label: bar.label,
          color: bar.color,
          rate: bar.rate,
          defects: bar.defects,
          prs: bar.prs,
        })
      }
    }
    return rows
  })

  const hoveredSliceBar = $derived.by(() => {
    if (
      presenter.effectiveSeriesMode !== 'children' ||
      presenter.hoveredBucketIdx === null ||
      !presenter.hoveredSeries
    ) {
      return null
    }
    return (
      sliceRows.find(
        (r) => r.idx === presenter.hoveredBucketIdx && r.seriesKey === presenter.hoveredSeries,
      ) ?? null
    )
  })

  const hoveredRow = $derived(
    presenter.hoveredBucketIdx !== null ? (aggRows[presenter.hoveredBucketIdx] ?? null) : null,
  )

  const dangerBandRows = $derived.by(() => {
    const maxY = Math.max(20, presenter.maxDefectPct)
    return bucketKeys.map((bucket) => ({ bucket, lo: 10, hi: maxY }))
  })

  const slicedDefinition = $derived.by(() => {
    const maxY = Math.max(20, presenter.maxDefectPct)
    const seriesHovered = presenter.hoveredSeries
    return defineChart({
      theme: DIFFLAB_CHART_THEME,
      margin: HERO_CHART_MARGIN,
      marks: [
        decorative(
          areaY(dangerBandRows, {
            id: 'defect-danger-band',
            x: 'bucket',
            y1: 'lo',
            y2: 'hi',
            fill: SEMANTIC_COLORS.neg,
            fillOpacity: 0.075,
          }),
        ),
        ruleY([10], {
          id: 'defect-threshold-rule',
          stroke: SEMANTIC_COLORS.warn,
          strokeDasharray: '3 3',
          strokeOpacity: 0.6,
          strokeWidth: 1,
        }),
        barY(sliceRows, {
          id: 'defect-sliced-bars',
          x: 'bucket',
          y: 'rate',
          z: 'seriesKey',
          key: (d) => `${d.bucket}:${d.seriesKey}`,
          layout: group({ padding: 0.14 }),
          fill: (d) =>
            !seriesHovered || d.seriesKey === seriesHovered
              ? d.color
              : `color-mix(in srgb, ${d.color} 18%, transparent)`,
          maxThickness: 14,
          radius: { end: 3 },
        }),
      ],
      scales: {
        x: {
          scale: scaleBand<string>().domain(bucketKeys).padding(0.28),
          axis: buildHeroXAxis(bucketKeys, presenter.metrics.granularity, true),
        },
        y: {
          scale: scaleLinear().domain([0, maxY]),
          axis: false,
          grid: false,
        },
      },
      focus: 'nearest',
      maxFocusDistance: 48,
    })
  })

  const aggregateDefinition = $derived.by(() => {
    const maxY = Math.max(20, presenter.maxDefectPct)
    const lastRow = aggRows.at(-1)
    const bugRows = aggRows.filter((r) => r.bugBarVal > 0)

    return defineChart({
      theme: DIFFLAB_CHART_THEME,
      margin: HERO_CHART_MARGIN,
      marks: [
        decorative(
          areaY(dangerBandRows, {
            id: 'defect-danger-band',
            x: 'bucket',
            y1: 'lo',
            y2: 'hi',
            fill: SEMANTIC_COLORS.neg,
            fillOpacity: 0.075,
          }),
        ),
        ruleY([10], {
          id: 'defect-threshold-rule',
          stroke: SEMANTIC_COLORS.warn,
          strokeDasharray: '3 3',
          strokeOpacity: 0.6,
          strokeWidth: 1,
        }),
        decorative(
          barY(bugRows, {
            id: 'defect-bug-ticks',
            x: 'bucket',
            y: 'bugBarVal',
            fill: SEMANTIC_COLORS.warn,
            fillOpacity: 0.55,
            maxThickness: 3,
            radius: 1.5,
          }),
        ),
        lineY(aggRows, {
          id: 'defect-rate-line',
          x: 'bucket',
          y: 'rate',
          key: 'bucket',
          stroke: SEMANTIC_COLORS.neg,
          strokeWidth: 1.5,
          lineCap: 'round',
          lineJoin: 'round',
          curve: MONOTONE_CURVE,
        }),
        ...(lastRow
          ? [
              decorative(
                dot([lastRow], {
                  id: 'defect-last-dot',
                  x: 'bucket',
                  y: 'rate',
                  r: 3,
                  fill: SEMANTIC_COLORS.neg,
                }),
              ),
            ]
          : []),
        ...(hoveredRow
          ? [
              ruleX([hoveredRow.bucket], { id: 'defect-hover-rule', ...HERO_CROSSHAIR_STYLE }),
              decorative(
                dot([hoveredRow], {
                  id: 'defect-hover-halo',
                  x: 'bucket',
                  y: 'rate',
                  r: 6.5,
                  fill: SEMANTIC_COLORS.neg,
                  fillOpacity: 0.2,
                }),
              ),
              decorative(
                dot([hoveredRow], {
                  id: 'defect-hover-dot',
                  x: 'bucket',
                  y: 'rate',
                  r: 3,
                  fill: SEMANTIC_COLORS.neg,
                  stroke: 'var(--card)',
                  strokeWidth: 1.5,
                }),
              ),
            ]
          : []),
      ],
      scales: {
        x: {
          scale: scalePoint<string>().domain(bucketKeys),
          axis: buildHeroXAxis(bucketKeys, presenter.metrics.granularity, false),
        },
        y: {
          scale: scaleLinear().domain([0, maxY]),
          axis: false,
          grid: false,
        },
      },
      focus: 'nearest-x',
      maxFocusDistance: Number.POSITIVE_INFINITY,
    })
  })
</script>

<div class={metricsStyles.chartCardPadded}>
  <div class={metricsStyles.chartHeroHeader}>
    <div class="flex flex-col gap-1.5">
      <div class="flex items-center gap-2">
        <span class="inline-block size-2 rounded-[2px] bg-rose-500"></span>
        <span class={metricsStyles.chartTitle}>Defect Rate</span>
        {#if presenter.defectDelta && presenter.hasBugData}
          <span class={deltaClass(presenter.defectDelta)}>
            {deltaGlyph(presenter.defectDelta)}
            {presenter.defectDelta.label}
          </span>
        {/if}
      </div>
      <div class="flex items-baseline gap-2.5">
        <span
          class={presenter.hasBugData
            ? presenter.metrics.defectRate > 0.1
              ? metricsStyles.kpiValueNeg
              : presenter.metrics.defectRate > 0.05
                ? metricsStyles.kpiValueWarn
                : metricsStyles.kpiValuePos
            : metricsStyles.kpiValue}
        >
          {presenter.hasBugData ? `${(presenter.metrics.defectRate * 100).toFixed(1)}%` : '—'}
        </span>
        <span class={metricsStyles.kpiMeta}>
          {presenter.hasBugData
            ? `${presenter.metrics.totals.bugsTracked} bugs · ${presenter.metrics.totals.defectsCaused} attributed`
            : 'No tracked bugs'}
        </span>
      </div>
    </div>

    <span
      class={presenter.hoveredBucketIdx !== null &&
      presenter.metrics.buckets[presenter.hoveredBucketIdx]
        ? metricsStyles.chartSub
        : metricsStyles.chartAnnotation}
    >
      {#if presenter.hoveredBucketIdx !== null && presenter.metrics.buckets[presenter.hoveredBucketIdx]}
        {@const hb = presenter.metrics.buckets[presenter.hoveredBucketIdx]!}
        {#if hoveredSliceBar}
          {fmtBucketLabel(hb.bucketStart, presenter.metrics.granularity)} · {hoveredSliceBar.label}
          {hoveredSliceBar.rate.toFixed(1)}% ({hoveredSliceBar.defects.toFixed(
            1,
          )}/{hoveredSliceBar.prs.toFixed(1)} PRs)
        {:else}
          {fmtBucketLabel(hb.bucketStart, presenter.metrics.granularity)} · {(
            presenter.bucketDefectRates[presenter.hoveredBucketIdx] ?? 0
          ).toFixed(1)}% ({hb.counters.defectsCaused} attr)
        {/if}
      {:else}
        10% target band
      {/if}
    </span>
  </div>

  <div class="h-44 w-full min-w-0 font-mono">
    {#if presenter.effectiveSeriesMode === 'children'}
      <Chart
        definition={slicedDefinition}
        height={176}
        initialWidth={440}
        ariaLabel="Defect rate percentage over time by slice"
        onFocusChange={(point) => {
          if (!point) {
            presenter.hoveredBucketIdx = null
            presenter.hoveredSeries = null
            return
          }
          presenter.hoveredBucketIdx = point.datum.idx
          presenter.hoveredSeries = point.datum.seriesKey
        }}
      />
    {:else}
      <Chart
        definition={aggregateDefinition}
        height={176}
        initialWidth={440}
        ariaLabel="Defect rate percentage over time"
        onFocusChange={(point) => {
          presenter.hoveredBucketIdx = point ? point.datum.idx : null
        }}
      />
    {/if}
  </div>
</div>
