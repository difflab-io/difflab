<!-- Hero trend chart showing merged pull requests, autorun coverage, and review cycles via TanStack Charts. -->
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

  type PrPointRow = {
    bucket: string
    idx: number
    autorun: number
    merged: number
  }

  type PrSliceRow = {
    bucket: string
    idx: number
    seriesKey: string
    color: string
    prsMerged: number
  }

  let { presenter }: Props = $props()

  function deltaClass(delta: MetricDelta): string {
    if (delta.tone === 'pos') return metricsStyles.deltaPos
    if (delta.tone === 'neg') return metricsStyles.deltaNeg
    return metricsStyles.deltaNeutral
  }

  const bucketKeys = $derived(presenter.metrics.buckets.map((b) => b.bucketStart))

  const aggRows = $derived<PrPointRow[]>(
    presenter.metrics.buckets.map((b, idx) => ({
      bucket: b.bucketStart,
      idx,
      autorun: b.counters.prsAutorun,
      merged: b.counters.prsMerged,
    })),
  )

  const sliceRows = $derived.by<PrSliceRow[]>(() => {
    if (presenter.effectiveSeriesMode !== 'children') return []
    const rows: PrSliceRow[] = []
    for (let idx = 0; idx < presenter.metrics.buckets.length; idx++) {
      const bucket = presenter.metrics.buckets[idx]!
      for (const child of presenter.children) {
        const prsMerged = child.byBucket[bucket.bucketStart]?.prsMerged ?? 0
        if (prsMerged > 0) {
          rows.push({
            bucket: bucket.bucketStart,
            idx,
            seriesKey: child.key,
            color: child.color,
            prsMerged,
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
    const maxY = Math.max(1, presenter.maxPrs)
    const seriesHovered = presenter.hoveredSeries
    return defineChart({
      theme: DIFFLAB_CHART_THEME,
      margin: HERO_CHART_MARGIN,
      marks: [
        barY(sliceRows, {
          id: 'prs-sliced',
          x: 'bucket',
          y: 'prsMerged',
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
    const maxY = Math.max(1, presenter.maxPrs)
    const hasManual = aggRows.some((r) => r.merged > r.autorun)
    const lastRow = aggRows.at(-1)

    return defineChart({
      theme: DIFFLAB_CHART_THEME,
      margin: HERO_CHART_MARGIN,
      gradients: [buildVerticalAreaGradient('area-prs', SEMANTIC_COLORS.violet, 0.18, 0)],
      marks: [
        decorative(
          areaY(aggRows, {
            id: 'prs-area',
            x: 'bucket',
            y: 'autorun',
            fill: 'url(#area-prs)',
            fillOpacity: 1,
            curve: MONOTONE_CURVE,
          }),
        ),
        ...(hasManual
          ? [
              decorative(
                lineY(aggRows, {
                  id: 'prs-total-line',
                  x: 'bucket',
                  y: 'merged',
                  stroke: SEMANTIC_COLORS.muted,
                  strokeWidth: 1.25,
                  strokeDasharray: '3 3',
                  lineCap: 'round',
                  curve: MONOTONE_CURVE,
                }),
              ),
            ]
          : []),
        lineY(aggRows, {
          id: 'prs-autorun-line',
          x: 'bucket',
          y: 'autorun',
          key: 'bucket',
          stroke: SEMANTIC_COLORS.violet,
          strokeWidth: 1.5,
          lineCap: 'round',
          lineJoin: 'round',
          curve: MONOTONE_CURVE,
        }),
        ...(lastRow
          ? [
              decorative(
                dot([lastRow], {
                  id: 'prs-last-dot',
                  x: 'bucket',
                  y: 'autorun',
                  r: 3,
                  fill: SEMANTIC_COLORS.violet,
                }),
              ),
            ]
          : []),
        ...(hoveredRow
          ? [
              ruleX([hoveredRow.bucket], { id: 'prs-hover-rule', ...HERO_CROSSHAIR_STYLE }),
              decorative(
                dot([hoveredRow], {
                  id: 'prs-hover-halo',
                  x: 'bucket',
                  y: 'autorun',
                  r: 6.5,
                  fill: SEMANTIC_COLORS.violet,
                  fillOpacity: 0.2,
                }),
              ),
              decorative(
                dot([hoveredRow], {
                  id: 'prs-hover-dot',
                  x: 'bucket',
                  y: 'autorun',
                  r: 3,
                  fill: SEMANTIC_COLORS.violet,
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
        <span class="inline-block size-2 rounded-[2px] bg-violet-500"></span>
        <span class={metricsStyles.chartTitle}>PRs Merged</span>
        {#if presenter.prsDelta && presenter.hasForgePrData}
          <span class={deltaClass(presenter.prsDelta)}>
            {deltaGlyph(presenter.prsDelta)}
            {presenter.prsDelta.label}
          </span>
        {/if}
      </div>
      <div class="flex items-baseline gap-2.5">
        <span
          class={presenter.hasForgePrData ? metricsStyles.kpiValueAccent : metricsStyles.kpiValue}
        >
          {presenter.hasForgePrData ? fmtInt(presenter.metrics.totals.prsMerged) : '—'}
        </span>
        <span class={metricsStyles.kpiMeta}>
          {presenter.hasForgePrData
            ? `${(presenter.metrics.autorunRate * 100).toFixed(0)}% autorun · ${presenter.metrics.avgReviewCycles.toFixed(1)} rev cycles`
            : 'No merged PR data'}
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
        {fmtBucketLabel(hb.bucketStart, presenter.metrics.granularity)} · {hb.counters.prsMerged} merged
        ({hb.counters.prsAutorun} auto)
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
        ariaLabel="Pull requests merged over time by slice"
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
        ariaLabel="Pull requests merged over time"
        onFocusChange={(point) => {
          presenter.hoveredBucketIdx = point ? point.datum.idx : null
        }}
      />
    {/if}
  </div>
</div>
