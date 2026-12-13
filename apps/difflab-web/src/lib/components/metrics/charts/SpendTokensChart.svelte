<!-- Hero trend chart showing LLM spend (USD) or token volume over time with unit toggle and slice stacking. -->
<script lang="ts">
  import {
    buildMonotoneAreaPath,
    buildMonotoneLinePath,
    fmtBucketLabel,
    fmtCompact,
    fmtCurrency,
    SEMANTIC_COLORS,
    type MetricDelta,
  } from '$lib/metrics/view-models.js'
  import {
    dateAnchor,
    deltaGlyph,
    HERO_CHART_GEOMETRY,
    heroBandX,
    heroPointX,
    scaleHeroY,
    shouldShowDateLabel,
    stackedBarPath,
    type MetricsAnalyticsPresenter,
  } from '$lib/metrics/presenter.svelte.js'
  import { metricsStyles } from '../styles.js'

  type Props = {
    presenter: MetricsAnalyticsPresenter
  }

  let { presenter }: Props = $props()

  const { width: CW, height: CH, margin: M, plotWidth: PW, plotHeight: PH } = HERO_CHART_GEOMETRY

  function deltaClass(delta: MetricDelta): string {
    if (delta.tone === 'pos') return metricsStyles.deltaPos
    if (delta.tone === 'neg') return metricsStyles.deltaNeg
    return metricsStyles.deltaNeutral
  }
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

  <svg viewBox={`0 0 ${CW} ${CH}`} class="h-44 w-full">
    <defs>
      <linearGradient id="dl-area-spend" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color={SEMANTIC_COLORS.sky} stop-opacity="0.18" />
        <stop offset="100%" stop-color={SEMANTIC_COLORS.sky} stop-opacity="0" />
      </linearGradient>
    </defs>

    <line
      x1={M.l}
      x2={CW - M.r}
      y1={M.t + PH}
      y2={M.t + PH}
      stroke="currentColor"
      class="text-border"
      stroke-opacity="0.45"
      shape-rendering="crispEdges"
    />

    {#if presenter.effectiveSeriesMode === 'children'}
      {#each presenter.metrics.buckets as bucket, idx (bucket.bucketStart)}
        {@const bx = heroBandX(idx, presenter.metrics.buckets.length)}
        {@const stacked = presenter.children.reduce(
          (acc, child) => {
            const cb = child.byBucket[bucket.bucketStart]
            const v = cb ? (presenter.costUnit === 'usd' ? cb.costUsd : cb.tokens) : 0
            const prevSum = acc.sum
            acc.sum += v
            acc.segs.push({ key: child.key, color: child.color, y0: prevSum, y1: acc.sum, v })
            return acc
          },
          {
            sum: 0,
            segs: [] as Array<{ key: string; color: string; y0: number; y1: number; v: number }>,
          },
        )}
        {@const nonZeroSegs = stacked.segs.filter((s) => s.v > 0)}
        {#each nonZeroSegs as seg, sIdx (seg.key)}
          {@const top = scaleHeroY(seg.y1, presenter.maxCost)}
          {@const bot = scaleHeroY(seg.y0, presenter.maxCost)}
          {@const isTop = sIdx === nonZeroSegs.length - 1}
          <path
            d={stackedBarPath(bx.x, top, bx.w, Math.max(1, bot - top), isTop)}
            fill={seg.color}
            opacity={presenter.seriesOpacity(seg.key)}
            role="img"
            onmouseenter={() => {
              presenter.hoveredSeries = seg.key
              presenter.hoveredBucketIdx = idx
            }}
            onmouseleave={() => {
              presenter.hoveredSeries = null
              presenter.hoveredBucketIdx = null
            }}
          />
        {/each}
        {#if shouldShowDateLabel(idx, presenter.metrics.buckets.length)}
          <text
            x={bx.cx}
            y={CH - 5}
            text-anchor="middle"
            class="fill-muted-foreground/75 font-mono text-[10px]"
          >
            {fmtBucketLabel(bucket.bucketStart, presenter.metrics.granularity)}
          </text>
        {/if}
      {/each}
    {:else if presenter.metrics.buckets.length > 0}
      {@const baseY = M.t + PH}
      {@const pts = presenter.metrics.buckets.map((b, i) => ({
        x: heroPointX(i, presenter.metrics.buckets.length),
        y: scaleHeroY(
          presenter.costUnit === 'usd'
            ? b.counters.costUsdMicros / 1_000_000
            : b.counters.tokensInput + b.counters.tokensOutput + b.counters.tokensCached,
          presenter.maxCost,
        ),
        b,
        i,
      }))}
      {@const lastPt = pts.at(-1)!}

      <path d={buildMonotoneAreaPath(pts, baseY)} fill="url(#dl-area-spend)" />
      <path
        d={buildMonotoneLinePath(pts)}
        fill="none"
        stroke={SEMANTIC_COLORS.sky}
        stroke-width="1.5"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
      <circle cx={lastPt.x} cy={lastPt.y} r="3" fill={SEMANTIC_COLORS.sky} />

      {#if presenter.hoveredBucketIdx !== null && pts[presenter.hoveredBucketIdx]}
        {@const hp = pts[presenter.hoveredBucketIdx]!}
        <line
          x1={hp.x}
          x2={hp.x}
          y1={M.t}
          y2={baseY}
          stroke="currentColor"
          class="text-muted-foreground"
          stroke-width="1"
          stroke-dasharray="2 3"
          stroke-opacity="0.5"
        />
        <circle cx={hp.x} cy={hp.y} r="6.5" fill={SEMANTIC_COLORS.sky} opacity="0.2" />
        <circle
          cx={hp.x}
          cy={hp.y}
          r="3"
          fill={SEMANTIC_COLORS.sky}
          stroke="currentColor"
          class="text-card"
          stroke-width="1.5"
        />
      {/if}

      {#each pts as p (p.b.bucketStart)}
        {@const stepW = PW / Math.max(1, presenter.metrics.buckets.length)}
        <rect
          x={Math.max(M.l, p.x - stepW / 2)}
          y={M.t}
          width={stepW}
          height={PH}
          fill="transparent"
          role="img"
          onmouseenter={() => (presenter.hoveredBucketIdx = p.i)}
          onmouseleave={() => (presenter.hoveredBucketIdx = null)}
        />
        {#if shouldShowDateLabel(p.i, presenter.metrics.buckets.length)}
          <text
            x={p.x}
            y={CH - 5}
            text-anchor={dateAnchor(p.i, presenter.metrics.buckets.length)}
            class="fill-muted-foreground/75 font-mono text-[10px]"
          >
            {fmtBucketLabel(p.b.bucketStart, presenter.metrics.granularity)}
          </text>
        {/if}
      {/each}
    {/if}
  </svg>
</div>
