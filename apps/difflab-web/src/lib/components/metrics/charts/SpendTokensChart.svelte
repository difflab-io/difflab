<!-- Hero trend chart showing LLM spend (USD) or token volume over time via TanStack Charts. -->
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
    fmtCompact,
    fmtCurrency,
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

  type SpendPointRow = {
    bucket: string
    idx: number
    value: number
  }

  type SpendSliceRow = {
    bucket: string
    idx: number
    seriesKey: string
    color: string
    value: number
  }

  let { presenter }: Props = $props()

  function deltaClass(delta: MetricDelta): string {
    if (delta.tone === 'pos') return metricsStyles.deltaPos
    if (delta.tone === 'neg') return metricsStyles.deltaNeg
    return metricsStyles.deltaNeutral
  }

  const bucketKeys = $derived(presenter.metrics.buckets.map((b) => b.bucketStart))

  const aggRows = $derived<SpendPointRow[]>(
    presenter.metrics.buckets.map((b, idx) => ({
      bucket: b.bucketStart,
      idx,
      value:
        presenter.costUnit === 'usd'
          ? b.counters.costUsdMicros / 1_000_000
          : b.counters.tokensInput + b.counters.tokensOutput + b.counters.tokensCached,
    })),
  )

  const sliceRows = $derived.by<SpendSliceRow[]>(() => {
    if (presenter.effectiveSeriesMode !== 'children') return []
    const rows: SpendSliceRow[] = []
    for (let idx = 0; idx < presenter.metrics.buckets.length; idx++) {
      const bucket = presenter.metrics.buckets[idx]!
      for (const child of presenter.children) {
        const cb = child.byBucket[bucket.bucketStart]
        const value = cb ? (presenter.costUnit === 'usd' ? cb.costUsd : cb.tokens) : 0
        if (value > 0) {
          rows.push({
            bucket: bucket.bucketStart,
            idx,
            seriesKey: child.key,
            color: child.color,
            value,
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
    const maxY = Math.max(1, presenter.maxCost)
    const seriesHovered = presenter.hoveredSeries
    return defineChart({
      theme: DIFFLAB_CHART_THEME,
      margin: HERO_CHART_MARGIN,
      marks: [
        barY(sliceRows, {
          id: 'spend-sliced',
          x: 'bucket',
          y: 'value',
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
    const maxY = Math.max(1, presenter.maxCost)
    const lastRow = aggRows.at(-1)
    return defineChart({
      theme: DIFFLAB_CHART_THEME,
      margin: HERO_CHART_MARGIN,
      gradients: [buildVerticalAreaGradient('area-spend', SEMANTIC_COLORS.sky, 0.18, 0)],
      marks: [
        decorative(
          areaY(aggRows, {
            id: 'spend-area',
            x: 'bucket',
            y: 'value',
            fill: 'url(#area-spend)',
            fillOpacity: 1,
            curve: MONOTONE_CURVE,
          }),
        ),
        lineY(aggRows, {
          id: 'spend-line',
          x: 'bucket',
          y: 'value',
          key: 'bucket',
          stroke: SEMANTIC_COLORS.sky,
          strokeWidth: 1.5,
          lineCap: 'round',
          lineJoin: 'round',
          curve: MONOTONE_CURVE,
        }),
        ...(lastRow
          ? [
              decorative(
                dot([lastRow], {
                  id: 'spend-last-dot',
                  x: 'bucket',
                  y: 'value',
                  r: 3,
                  fill: SEMANTIC_COLORS.sky,
                }),
              ),
            ]
          : []),
        ...(hoveredRow
          ? [
              ruleX([hoveredRow.bucket], { id: 'spend-hover-rule', ...HERO_CROSSHAIR_STYLE }),
              decorative(
                dot([hoveredRow], {
                  id: 'spend-hover-halo',
                  x: 'bucket',
                  y: 'value',
                  r: 6.5,
                  fill: SEMANTIC_COLORS.sky,
                  fillOpacity: 0.2,
                }),
              ),
              decorative(
                dot([hoveredRow], {
                  id: 'spend-hover-dot',
                  x: 'bucket',
                  y: 'value',
                  r: 3,
                  fill: SEMANTIC_COLORS.sky,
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
        <span class="inline-block size-2 rounded-[2px] bg-sky-500"></span>
        <span class={metricsStyles.chartTitle}>Total Spend</span>
        {#if presenter.spendDelta && presenter.hasUsage}
          <span class={deltaClass(presenter.spendDelta)}>
            {deltaGlyph(presenter.spendDelta)}
            {presenter.spendDelta.label}
          </span>
        {/if}
      </div>
      <div class="flex items-baseline gap-2.5">
        <span class={presenter.hasUsage ? metricsStyles.kpiValueSky : metricsStyles.kpiValue}>
          {presenter.hasUsage ? fmtCurrency(presenter.totalSpendUsd) : '—'}
        </span>
        <span class={metricsStyles.kpiMeta}>
          {presenter.hasUsage ? `${fmtCompact(presenter.totalTokens)} tokens` : 'No usage captured'}
        </span>
      </div>
    </div>

    <div class="flex items-center gap-2">
      {#if presenter.hoveredBucketIdx !== null && presenter.metrics.buckets[presenter.hoveredBucketIdx]}
        {@const hb = presenter.metrics.buckets[presenter.hoveredBucketIdx]!}
        <span class={metricsStyles.chartSub}>
          {fmtBucketLabel(hb.bucketStart, presenter.metrics.granularity)} ·
          {presenter.costUnit === 'usd'
            ? fmtCurrency(hb.counters.costUsdMicros / 1_000_000)
            : fmtCompact(
                hb.counters.tokensInput + hb.counters.tokensOutput + hb.counters.tokensCached,
              )}
        </span>
      {/if}
      <div class={metricsStyles.segmented}>
        <button
          type="button"
          class={presenter.costUnit === 'usd'
            ? metricsStyles.segmentedItemActive
            : metricsStyles.segmentedItem}
          onclick={() => (presenter.costUnit = 'usd')}
        >
          $
        </button>
        <button
          type="button"
          class={presenter.costUnit === 'tokens'
            ? metricsStyles.segmentedItemActive
            : metricsStyles.segmentedItem}
          onclick={() => (presenter.costUnit = 'tokens')}
        >
          Tok
        </button>
      </div>
    </div>
  </div>

  <div class="h-44 w-full min-w-0 font-mono">
    {#if presenter.effectiveSeriesMode === 'children'}
      <Chart
        definition={slicedDefinition}
        height={176}
        initialWidth={440}
        ariaLabel="Total LLM spend and token volume over time by slice"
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
        ariaLabel="Total LLM spend and token volume over time"
        onFocusChange={(point) => {
          presenter.hoveredBucketIdx = point ? point.datum.idx : null
        }}
      />
    {/if}
  </div>
</div>
