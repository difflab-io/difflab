<!-- Mirrored diverging LOC chart (+added above, -deleted below, dashed net delta) with GitHub-style diff blocks. -->
<script lang="ts">
  import {
    buildMonotoneAreaPath,
    buildMonotoneLinePath,
    fmtBucketLabel,
    fmtCompact,
    fmtInt,
    SEMANTIC_COLORS,
  } from '$lib/metrics/view-models.js'
  import {
    dateAnchor,
    HERO_CHART_GEOMETRY,
    heroPointX,
    shouldShowDateLabel,
    type MetricsAnalyticsPresenter,
  } from '$lib/metrics/presenter.svelte.js'
  import { metricsStyles } from '../styles.js'

  type Props = {
    presenter: MetricsAnalyticsPresenter
  }

  let { presenter }: Props = $props()

  const { width: CW, height: CH, margin: M, plotWidth: PW, plotHeight: PH } = HERO_CHART_GEOMETRY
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

  <svg viewBox={`0 0 ${CW} ${CH}`} class="h-44 w-full">
    <defs>
      <linearGradient id="dl-area-loc-add" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color={SEMANTIC_COLORS.pos} stop-opacity="0.2" />
        <stop offset="100%" stop-color={SEMANTIC_COLORS.pos} stop-opacity="0.01" />
      </linearGradient>
      <linearGradient id="dl-area-loc-del" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color={SEMANTIC_COLORS.neg} stop-opacity="0.01" />
        <stop offset="100%" stop-color={SEMANTIC_COLORS.neg} stop-opacity="0.2" />
      </linearGradient>
    </defs>

    <line
      x1={M.l}
      x2={CW - M.r}
      y1={presenter.locZeroY}
      y2={presenter.locZeroY}
      stroke="currentColor"
      class="text-border"
      stroke-opacity="0.55"
      shape-rendering="crispEdges"
    />

    {#if presenter.metrics.buckets.length > 0}
      {@const addPts = presenter.metrics.buckets.map((b, i) => ({
        x: heroPointX(i, presenter.metrics.buckets.length),
        y: presenter.locZeroY - (b.counters.linesAdded / presenter.locDomain) * (PH / 2),
      }))}
      {@const delPts = presenter.metrics.buckets.map((b, i) => ({
        x: heroPointX(i, presenter.metrics.buckets.length),
        y: presenter.locZeroY + (b.counters.linesDeleted / presenter.locDomain) * (PH / 2),
      }))}
      {@const netPts = presenter.metrics.buckets.map((b, i) => ({
        x: heroPointX(i, presenter.metrics.buckets.length),
        y:
          presenter.locZeroY -
          ((b.counters.linesAdded - b.counters.linesDeleted) / presenter.locDomain) * (PH / 2),
      }))}
      {@const lastAdd = addPts.at(-1)!}
      {@const lastDel = delPts.at(-1)!}

      <path d={buildMonotoneAreaPath(addPts, presenter.locZeroY)} fill="url(#dl-area-loc-add)" />
      <path
        d={buildMonotoneLinePath(addPts)}
        fill="none"
        stroke={SEMANTIC_COLORS.pos}
        stroke-width="1.5"
        stroke-linecap="round"
      />
      <path d={buildMonotoneAreaPath(delPts, presenter.locZeroY)} fill="url(#dl-area-loc-del)" />
      <path
        d={buildMonotoneLinePath(delPts)}
        fill="none"
        stroke={SEMANTIC_COLORS.neg}
        stroke-width="1.5"
        stroke-linecap="round"
      />
      <path
        d={buildMonotoneLinePath(netPts)}
        fill="none"
        stroke="currentColor"
        class="text-foreground"
        stroke-opacity="0.4"
        stroke-width="1"
        stroke-dasharray="3 3"
      />

      <circle cx={lastAdd.x} cy={lastAdd.y} r="2.75" fill={SEMANTIC_COLORS.pos} />
      <circle cx={lastDel.x} cy={lastDel.y} r="2.75" fill={SEMANTIC_COLORS.neg} />

      {#if presenter.hoveredBucketIdx !== null && addPts[presenter.hoveredBucketIdx] && delPts[presenter.hoveredBucketIdx]}
        {@const ha = addPts[presenter.hoveredBucketIdx]!}
        {@const hd = delPts[presenter.hoveredBucketIdx]!}
        <line
          x1={ha.x}
          x2={ha.x}
          y1={M.t}
          y2={M.t + PH}
          stroke="currentColor"
          class="text-muted-foreground"
          stroke-width="1"
          stroke-dasharray="2 3"
          stroke-opacity="0.5"
        />
        <circle cx={ha.x} cy={ha.y} r="6" fill={SEMANTIC_COLORS.pos} opacity="0.2" />
        <circle
          cx={ha.x}
          cy={ha.y}
          r="3"
          fill={SEMANTIC_COLORS.pos}
          stroke="currentColor"
          class="text-card"
          stroke-width="1.4"
        />
        <circle cx={hd.x} cy={hd.y} r="6" fill={SEMANTIC_COLORS.neg} opacity="0.2" />
        <circle
          cx={hd.x}
          cy={hd.y}
          r="3"
          fill={SEMANTIC_COLORS.neg}
          stroke="currentColor"
          class="text-card"
          stroke-width="1.4"
        />
      {/if}

      {#each presenter.metrics.buckets as bucket, idx (bucket.bucketStart)}
        {@const pt = addPts[idx]!}
        {@const stepW = PW / Math.max(1, presenter.metrics.buckets.length)}
        <rect
          x={Math.max(M.l, pt.x - stepW / 2)}
          y={M.t}
          width={stepW}
          height={PH}
          fill="transparent"
          role="img"
          onmouseenter={() => (presenter.hoveredBucketIdx = idx)}
          onmouseleave={() => (presenter.hoveredBucketIdx = null)}
        />
        {#if shouldShowDateLabel(idx, presenter.metrics.buckets.length)}
          <text
            x={pt.x}
            y={CH - 5}
            text-anchor={dateAnchor(idx, presenter.metrics.buckets.length)}
            class="fill-muted-foreground/75 font-mono text-[10px]"
          >
            {fmtBucketLabel(bucket.bucketStart, presenter.metrics.granularity)}
          </text>
        {/if}
      {/each}
    {/if}
  </svg>
</div>
