<!-- Hero trend chart showing cumulative and per-period estimated labor saved via TanStack Charts. -->
<script lang="ts">
  import { areaY, barY, defineChart, dot, lineY, ruleX } from '@tanstack/charts'
  import { decorative } from '@tanstack/charts/mark/decorative'
  import { scaleLinear } from '@tanstack/charts/scales/linear'
  import { scalePoint } from '@tanstack/charts/scales/point'
  import { Chart } from '@tanstack/charts/svelte'
  import { Info } from 'lucide-svelte'
  import {
    fmtBucketLabel,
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

  type LaborPointRow = {
    bucket: string
    idx: number
    cumulative: number
    period: number
  }

  let { presenter }: Props = $props()

  function deltaClass(delta: MetricDelta): string {
    if (delta.tone === 'pos') return metricsStyles.deltaPos
    if (delta.tone === 'neg') return metricsStyles.deltaNeg
    return metricsStyles.deltaNeutral
  }

  const bucketKeys = $derived(presenter.metrics.buckets.map((b) => b.bucketStart))

  const rows = $derived<LaborPointRow[]>(
    presenter.metrics.buckets.map((b, idx) => ({
      bucket: b.bucketStart,
      idx,
      cumulative:
        presenter.laborUnit === 'hours'
          ? (presenter.bucketCumulativeLabor[idx]?.hours ?? 0)
          : (presenter.bucketCumulativeLabor[idx]?.usd ?? 0),
      period:
        presenter.laborUnit === 'hours'
          ? (presenter.bucketLaborSeries[idx]?.hours ?? 0)
          : (presenter.bucketLaborSeries[idx]?.usd ?? 0),
    })),
  )

  const hoveredRow = $derived(
    presenter.hoveredBucketIdx !== null ? (rows[presenter.hoveredBucketIdx] ?? null) : null,
  )

  const definition = $derived.by(() => {
    const maxY = Math.max(1, presenter.maxLaborCum)
    const lastRow = rows.at(-1)
    const periodRows = rows.filter((r) => r.period > 0)

    return defineChart({
      theme: DIFFLAB_CHART_THEME,
      margin: HERO_CHART_MARGIN,
      gradients: [buildVerticalAreaGradient('area-labor', SEMANTIC_COLORS.pos, 0.16, 0)],
      marks: [
        decorative(
          areaY(rows, {
            id: 'labor-area',
            x: 'bucket',
            y: 'cumulative',
            fill: 'url(#area-labor)',
            fillOpacity: 1,
            curve: MONOTONE_CURVE,
          }),
        ),
        decorative(
          barY(periodRows, {
            id: 'labor-period-bars',
            x: 'bucket',
            y: 'period',
            fill: SEMANTIC_COLORS.pos,
            fillOpacity: 0.28,
            maxThickness: 6,
            radius: 3,
          }),
        ),
        lineY(rows, {
          id: 'labor-cum-line',
          x: 'bucket',
          y: 'cumulative',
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
                  id: 'labor-last-dot',
                  x: 'bucket',
                  y: 'cumulative',
                  r: 3,
                  fill: SEMANTIC_COLORS.pos,
                }),
              ),
            ]
          : []),
        ...(hoveredRow
          ? [
              ruleX([hoveredRow.bucket], { id: 'labor-hover-rule', ...HERO_CROSSHAIR_STYLE }),
              decorative(
                dot([hoveredRow], {
                  id: 'labor-hover-halo',
                  x: 'bucket',
                  y: 'cumulative',
                  r: 6.5,
                  fill: SEMANTIC_COLORS.pos,
                  fillOpacity: 0.2,
                }),
              ),
              decorative(
                dot([hoveredRow], {
                  id: 'labor-hover-dot',
                  x: 'bucket',
                  y: 'cumulative',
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
        <span class={metricsStyles.chartTitle}>Labor Saved</span>
        {#if presenter.laborDelta}
          <span class={deltaClass(presenter.laborDelta)}>
            {deltaGlyph(presenter.laborDelta)}
            {presenter.laborDelta.label}
          </span>
        {/if}
        <button
          type="button"
          aria-label="Labor saved formula"
          class="cursor-pointer text-muted-foreground hover:text-foreground"
          onclick={() => (presenter.showFormula = !presenter.showFormula)}
        >
          <Info class="size-3" />
        </button>
      </div>
      <div class="flex items-baseline gap-2.5">
        <span class={metricsStyles.kpiValuePos}>{presenter.metrics.laborSaved.hours}h</span>
        <span class={metricsStyles.kpiMeta}>
          ~{fmtCurrency(presenter.metrics.laborSaved.usd)} at ${presenter.metrics.laborSaved.formula
            .hourlyRateUsd}/hr
        </span>
      </div>
    </div>

    <div class="flex items-center gap-2">
      {#if presenter.hoveredBucketIdx !== null && presenter.bucketLaborSeries[presenter.hoveredBucketIdx] && presenter.metrics.buckets[presenter.hoveredBucketIdx]}
        {@const hl = presenter.bucketLaborSeries[presenter.hoveredBucketIdx]!}
        {@const hb = presenter.metrics.buckets[presenter.hoveredBucketIdx]!}
        <span class={metricsStyles.chartSub}>
          {fmtBucketLabel(hb.bucketStart, presenter.metrics.granularity)} ·
          {presenter.laborUnit === 'hours' ? `${hl.hours}h` : fmtCurrency(hl.usd)}
        </span>
      {/if}
      <div class={metricsStyles.segmented}>
        <button
          type="button"
          class={presenter.laborUnit === 'hours'
            ? metricsStyles.segmentedItemActive
            : metricsStyles.segmentedItem}
          onclick={() => (presenter.laborUnit = 'hours')}
        >
          Hrs
        </button>
        <button
          type="button"
          class={presenter.laborUnit === 'usd'
            ? metricsStyles.segmentedItemActive
            : metricsStyles.segmentedItem}
          onclick={() => (presenter.laborUnit = 'usd')}
        >
          $
        </button>
      </div>
    </div>
  </div>

  {#if presenter.showFormula}
    <p class="rounded-md bg-muted/30 px-2.5 py-1.5 font-mono text-[10px] text-muted-foreground">
      Succeeded flows × baseline minutes ({JSON.stringify(
        presenter.metrics.laborSaved.formula.flowMinutes,
      )}) + autorun LOC × {presenter.metrics.laborSaved.formula.minutesPer100Loc} min / 100 LOC at $
      {presenter.metrics.laborSaved.formula.hourlyRateUsd}/hr.
    </p>
  {/if}

  <div class="h-44 w-full min-w-0 font-mono">
    <Chart
      {definition}
      height={176}
      initialWidth={440}
      ariaLabel="Cumulative and per-period labor saved"
      onFocusChange={(point) => {
        if (!point) {
          presenter.hoveredBucketIdx = null
          return
        }
        presenter.hoveredBucketIdx = (point.datum as LaborPointRow).idx
      }}
    />
  </div>
</div>
