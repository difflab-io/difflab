<!-- Mirrored diverging LOC chart (+added above, -deleted below, dashed net delta) via TanStack Charts. -->
<script lang="ts">
  import { areaY, defineChart, dot, lineY, ruleX, ruleY } from '@tanstack/charts'
  import { decorative } from '@tanstack/charts/mark/decorative'
  import { scaleLinear } from '@tanstack/charts/scales/linear'
  import { scalePoint } from '@tanstack/charts/scales/point'
  import { Chart } from '@tanstack/charts/svelte'
  import { fmtBucketLabel, fmtCompact, fmtInt, SEMANTIC_COLORS } from '$lib/metrics/view-models.js'
  import type { MetricsAnalyticsPresenter } from '$lib/metrics/presenter.svelte.js'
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

  type LocPointRow = {
    bucket: string
    idx: number
    added: number
    deletedNeg: number
    net: number
  }

  let { presenter }: Props = $props()

  const bucketKeys = $derived(presenter.metrics.buckets.map((b) => b.bucketStart))

  const rows = $derived<LocPointRow[]>(
    presenter.metrics.buckets.map((b, idx) => ({
      bucket: b.bucketStart,
      idx,
      added: b.counters.linesAdded,
      deletedNeg: -b.counters.linesDeleted,
      net: b.counters.linesAdded - b.counters.linesDeleted,
    })),
  )

  const hoveredRow = $derived(
    presenter.hoveredBucketIdx !== null ? (rows[presenter.hoveredBucketIdx] ?? null) : null,
  )

  const definition = $derived.by(() => {
    const domain = Math.max(1, presenter.locDomain)
    const lastRow = rows.at(-1)

    return defineChart({
      theme: DIFFLAB_CHART_THEME,
      margin: HERO_CHART_MARGIN,
      gradients: [
        buildVerticalAreaGradient('area-loc-add', SEMANTIC_COLORS.pos, 0.2, 0.01),
        buildVerticalAreaGradient('area-loc-del', SEMANTIC_COLORS.neg, 0.01, 0.2),
      ],
      marks: [
        ruleY([0], {
          id: 'loc-zero-rule',
          stroke: 'var(--border)',
          strokeOpacity: 0.55,
          strokeWidth: 1,
        }),
        decorative(
          areaY(rows, {
            id: 'loc-add-area',
            x: 'bucket',
            y1: 0,
            y2: 'added',
            fill: 'url(#area-loc-add)',
            fillOpacity: 1,
            curve: MONOTONE_CURVE,
          }),
        ),
        decorative(
          areaY(rows, {
            id: 'loc-del-area',
            x: 'bucket',
            y1: 'deletedNeg',
            y2: 0,
            fill: 'url(#area-loc-del)',
            fillOpacity: 1,
            curve: MONOTONE_CURVE,
          }),
        ),
        decorative(
          lineY(rows, {
            id: 'loc-net-line',
            x: 'bucket',
            y: 'net',
            stroke: 'var(--foreground)',
            strokeOpacity: 0.4,
            strokeWidth: 1,
            strokeDasharray: '3 3',
            curve: MONOTONE_CURVE,
          }),
        ),
        decorative(
          lineY(rows, {
            id: 'loc-del-line',
            x: 'bucket',
            y: 'deletedNeg',
            stroke: SEMANTIC_COLORS.neg,
            strokeWidth: 1.5,
            lineCap: 'round',
            curve: MONOTONE_CURVE,
          }),
        ),
        lineY(rows, {
          id: 'loc-add-line',
          x: 'bucket',
          y: 'added',
          key: 'bucket',
          stroke: SEMANTIC_COLORS.pos,
          strokeWidth: 1.5,
          lineCap: 'round',
          curve: MONOTONE_CURVE,
        }),
        ...(lastRow
          ? [
              decorative(
                dot([lastRow], {
                  id: 'loc-last-add',
                  x: 'bucket',
                  y: 'added',
                  r: 2.75,
                  fill: SEMANTIC_COLORS.pos,
                }),
              ),
              decorative(
                dot([lastRow], {
                  id: 'loc-last-del',
                  x: 'bucket',
                  y: 'deletedNeg',
                  r: 2.75,
                  fill: SEMANTIC_COLORS.neg,
                }),
              ),
            ]
          : []),
        ...(hoveredRow
          ? [
              ruleX([hoveredRow.bucket], { id: 'loc-hover-rule', ...HERO_CROSSHAIR_STYLE }),
              decorative(
                dot([hoveredRow], {
                  id: 'loc-hover-add-halo',
                  x: 'bucket',
                  y: 'added',
                  r: 6,
                  fill: SEMANTIC_COLORS.pos,
                  fillOpacity: 0.2,
                }),
              ),
              decorative(
                dot([hoveredRow], {
                  id: 'loc-hover-add',
                  x: 'bucket',
                  y: 'added',
                  r: 3,
                  fill: SEMANTIC_COLORS.pos,
                  stroke: 'var(--card)',
                  strokeWidth: 1.4,
                }),
              ),
              decorative(
                dot([hoveredRow], {
                  id: 'loc-hover-del-halo',
                  x: 'bucket',
                  y: 'deletedNeg',
                  r: 6,
                  fill: SEMANTIC_COLORS.neg,
                  fillOpacity: 0.2,
                }),
              ),
              decorative(
                dot([hoveredRow], {
                  id: 'loc-hover-del',
                  x: 'bucket',
                  y: 'deletedNeg',
                  r: 3,
                  fill: SEMANTIC_COLORS.neg,
                  stroke: 'var(--card)',
                  strokeWidth: 1.4,
                }),
              ),
            ]
          : []),
      ],
      scales: {
        x: {
          scale: scalePoint<string>().domain(bucketKeys),
          axis: {
            ...buildHeroXAxis(bucketKeys, presenter.metrics.granularity, false),
            line: false,
          },
        },
        y: {
          scale: scaleLinear().domain([-domain, domain]),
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
        <span class={metricsStyles.chartTitle}>LOC Changed</span>
        {#if presenter.hasForgePrData}
          <span class={metricsStyles.diffBlocks} aria-label="Git diff ratio">
            {#each Array(presenter.totalDiffBlocks.green) as _, i (`g-${i}`)}
              <span class={metricsStyles.diffBlockAdd}></span>
            {/each}
            {#each Array(presenter.totalDiffBlocks.red) as _, i (`r-${i}`)}
              <span class={metricsStyles.diffBlockDel}></span>
            {/each}
            {#each Array(presenter.totalDiffBlocks.muted) as _, i (`m-${i}`)}
              <span class={metricsStyles.diffBlockMuted}></span>
            {/each}
          </span>
        {/if}
      </div>
      <div class="flex flex-wrap items-baseline gap-2.5">
        {#if presenter.hasForgePrData}
          <span class="font-mono text-lg font-semibold leading-none tabular-nums">
            <span class={metricsStyles.diffAdd}>+{fmtInt(presenter.metrics.totals.linesAdded)}</span
            >
            {' '}
            <span class={metricsStyles.diffDel}
              >-{fmtInt(presenter.metrics.totals.linesDeleted)}</span
            >
          </span>
          <span class={metricsStyles.kpiMeta}>
            Net {presenter.metrics.totals.linesAdded - presenter.metrics.totals.linesDeleted >= 0
              ? '+'
              : ''}
            {fmtInt(presenter.metrics.totals.linesAdded - presenter.metrics.totals.linesDeleted)} lines
          </span>
        {:else}
          <span class={metricsStyles.kpiValue}>—</span>
          <span class={metricsStyles.kpiMeta}>No PR diff stats</span>
        {/if}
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
        {fmtBucketLabel(hb.bucketStart, presenter.metrics.granularity)} ·
        <span class={metricsStyles.diffAdd}>+{fmtCompact(hb.counters.linesAdded)}</span>
        /
        <span class={metricsStyles.diffDel}>-{fmtCompact(hb.counters.linesDeleted)}</span>
      {:else}
        +added / -deleted
      {/if}
    </span>
  </div>

  <div class="h-44 w-full min-w-0 font-mono">
    <Chart
      {definition}
      height={176}
      initialWidth={440}
      ariaLabel="Lines of code added and deleted over time"
      onFocusChange={(point) => {
        if (!point) {
          presenter.hoveredBucketIdx = null
          return
        }
        presenter.hoveredBucketIdx = (point.datum as LocPointRow).idx
      }}
    />
  </div>
</div>
