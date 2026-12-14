<!-- Hero trend chart showing succeeded/failed flow runs over time via TanStack Charts. -->
<script lang="ts">
  import { areaY, barY, defineChart, dot, lineY, ruleX } from '@tanstack/charts'
  import { decorative } from '@tanstack/charts/mark/decorative'
  import { scaleBand } from '@tanstack/charts/scales/band'
  import { scaleLinear } from '@tanstack/charts/scales/linear'
  import { scalePoint } from '@tanstack/charts/scales/point'
  import { stack } from '@tanstack/charts/stack'
  import { Chart } from '@tanstack/charts/svelte'
  import {
    fmtBucketLabel,
    fmtInt,
    SEMANTIC_COLORS,
    type MetricDelta,
  } from '$lib/metrics/view-models.js'
  import { deltaGlyph, type MetricsAnalyticsPresenter } from '$lib/metrics/presenter.svelte.js'
  import { metricsStyles } from '../styles.js'
  import {
    buildHeroXAxis,
    buildVerticalAreaGradient,
    DIFFLAB_CHART_THEME,
    HERO_CHART_MARGIN,
    HERO_CROSSHAIR_STYLE,
    MONOTONE_CURVE,
  } from './tanstack-theme.js'

  type Props = {
    presenter: MetricsAnalyticsPresenter
  }

  type FlowPointRow = {
    bucket: string
    idx: number
    total: number
    succeeded: number
    failed: number
    tickVal: number
  }

  type FlowSliceRow = {
    bucket: string
    idx: number
    seriesKey: string
    color: string
    runs: number
  }

  let { presenter }: Props = $props()

  function deltaClass(delta: MetricDelta): string {
    if (delta.tone === 'pos') return metricsStyles.deltaPos
    if (delta.tone === 'neg') return metricsStyles.deltaNeg
    return metricsStyles.deltaNeutral
  }

  const bucketKeys = $derived(presenter.metrics.buckets.map((b) => b.bucketStart))

  const aggRows = $derived<FlowPointRow[]>(
    presenter.metrics.buckets.map((b, idx) => ({
      bucket: b.bucketStart,
      idx,
      total: b.counters.succeeded + b.counters.failed,
      succeeded: b.counters.succeeded,
      failed: b.counters.failed,
      tickVal: (b.counters.succeeded / Math.max(1, presenter.maxFlows)) * presenter.maxFlows * 0.16,
    })),
  )

  const sliceRows = $derived.by<FlowSliceRow[]>(() => {
    if (presenter.effectiveSeriesMode !== 'children') return []
    const rows: FlowSliceRow[] = []
    for (let idx = 0; idx < presenter.metrics.buckets.length; idx++) {
      const bucket = presenter.metrics.buckets[idx]!
      for (const child of presenter.children) {
        const runs = child.byBucket[bucket.bucketStart]?.runs ?? 0
        if (runs > 0) {
          rows.push({
            bucket: bucket.bucketStart,
            idx,
            seriesKey: child.key,
            color: child.color,
            runs,
          })
        }
      }
    }
    return rows
  })

  const hoveredRow = $derived(
    presenter.hoveredBucketIdx !== null ? (aggRows[presenter.hoveredBucketIdx] ?? null) : null,
  )

  const slicedDefinition = $derived.by(() => {
    const maxY = Math.max(1, presenter.maxFlows)
    const seriesHovered = presenter.hoveredSeries
    return defineChart({
      theme: DIFFLAB_CHART_THEME,
      margin: HERO_CHART_MARGIN,
      marks: [
        barY(sliceRows, {
          id: 'flows-sliced',
          x: 'bucket',
          y: 'runs',
          z: 'seriesKey',
          key: (d) => `${d.bucket}:${d.seriesKey}`,
          layout: stack(),
          fill: (d) =>
            !seriesHovered || d.seriesKey === seriesHovered
              ? d.color
              : `color-mix(in srgb, ${d.color} 18%, transparent)`,
          maxThickness: 20,
          radius: { end: 3, stack: 'outer' },
        }),
      ],
      scales: {
        x: {
          scale: scaleBand<string>().domain(bucketKeys).padding(0.32),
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
    const maxY = Math.max(1, presenter.maxFlows)
    const hasFail = aggRows.some((r) => r.failed > 0)
    const lastRow = aggRows.at(-1)
    const tickRows = aggRows.filter((r) => r.succeeded > 0)

    return defineChart({
      theme: DIFFLAB_CHART_THEME,
      margin: HERO_CHART_MARGIN,
      gradients: [
        buildVerticalAreaGradient('area-flows-ok', SEMANTIC_COLORS.pos, 0.18, 0),
        buildVerticalAreaGradient('area-flows-fail', SEMANTIC_COLORS.neg, 0.2, 0),
      ],
      marks: [
        decorative(
          areaY(aggRows, {
            id: 'flows-ok-area',
            x: 'bucket',
            y: 'total',
            fill: 'url(#area-flows-ok)',
            fillOpacity: 1,
            curve: MONOTONE_CURVE,
          }),
        ),
        decorative(
          barY(tickRows, {
            id: 'flows-activity-ticks',
            x: 'bucket',
            y: 'tickVal',
            fill: SEMANTIC_COLORS.pos,
            fillOpacity: 0.32,
            maxThickness: 3,
            radius: 1.5,
          }),
        ),
        ...(hasFail
          ? [
              decorative(
                areaY(aggRows, {
                  id: 'flows-fail-area',
                  x: 'bucket',
                  y: 'failed',
                  fill: 'url(#area-flows-fail)',
                  fillOpacity: 1,
                  curve: MONOTONE_CURVE,
                }),
              ),
              decorative(
                lineY(aggRows, {
                  id: 'flows-fail-line',
                  x: 'bucket',
                  y: 'failed',
                  stroke: SEMANTIC_COLORS.neg,
                  strokeWidth: 1.25,
                  strokeOpacity: 0.8,
                  curve: MONOTONE_CURVE,
                }),
              ),
            ]
          : []),
        lineY(aggRows, {
          id: 'flows-ok-line',
          x: 'bucket',
          y: 'total',
          key: 'bucket',
          stroke: SEMANTIC_COLORS.pos,
          strokeWidth: 1.5,
          lineCap: 'round',
          lineJoin: 'round',
          curve: MONOTONE_CURVE,
        }),
        ...(lastRow
          ? [
              decorative(
                dot([lastRow], {
                  id: 'flows-last-dot',
                  x: 'bucket',
                  y: 'total',
                  r: 3,
                  fill: SEMANTIC_COLORS.pos,
                }),
              ),
            ]
          : []),
        ...(hoveredRow
          ? [
              ruleX([hoveredRow.bucket], { id: 'flows-hover-rule', ...HERO_CROSSHAIR_STYLE }),
              decorative(
                dot([hoveredRow], {
                  id: 'flows-hover-halo',
                  x: 'bucket',
                  y: 'total',
                  r: 6.5,
                  fill: SEMANTIC_COLORS.pos,
                  fillOpacity: 0.2,
                }),
              ),
              decorative(
                dot([hoveredRow], {
                  id: 'flows-hover-dot',
                  x: 'bucket',
                  y: 'total',
                  r: 3,
                  fill: SEMANTIC_COLORS.pos,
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
        <span class="inline-block size-2 rounded-[2px] bg-emerald-500"></span>
        <span class={metricsStyles.chartTitle}>Flows Succeeded</span>
        {#if presenter.flowsDelta}
          <span class={deltaClass(presenter.flowsDelta)}>
            {deltaGlyph(presenter.flowsDelta)}
            {presenter.flowsDelta.label}
          </span>
        {/if}
      </div>
      <div class="flex items-baseline gap-2.5">
        <span class={metricsStyles.kpiValuePos}>{fmtInt(presenter.metrics.totals.succeeded)}</span>
        <span class={metricsStyles.kpiMeta}>
          {presenter.metrics.totals.runs > 0
            ? `${((presenter.metrics.totals.succeeded / presenter.metrics.totals.runs) * 100).toFixed(1)}% of ${fmtInt(presenter.metrics.totals.runs)} runs`
            : 'No runs'}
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
        {fmtBucketLabel(hb.bucketStart, presenter.metrics.granularity)} · {hb.counters.succeeded} ok ·
        {hb.counters.failed} fail
      {:else}
        per {presenter.metrics.granularity}
      {/if}
    </span>
  </div>

  <div class="h-44 w-full min-w-0 font-mono">
    {#if presenter.effectiveSeriesMode === 'children'}
      <Chart
        definition={slicedDefinition}
        height={176}
        initialWidth={440}
        ariaLabel="Flows succeeded over time by slice"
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
        ariaLabel="Flows succeeded over time"
        onFocusChange={(point) => {
          presenter.hoveredBucketIdx = point ? point.datum.idx : null
        }}
      />
    {/if}
  </div>
</div>
