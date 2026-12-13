<!-- Hero trend chart showing succeeded/failed flow runs over time (aggregate area + activity ticks or sliced stacked bars). -->
<script lang="ts">
  import {
    buildMonotoneAreaPath,
    buildMonotoneLinePath,
    fmtBucketLabel,
    fmtInt,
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

  <svg viewBox={`0 0 ${CW} ${CH}`} class="h-44 w-full">
    <defs>
      <linearGradient id="dl-area-flows-ok" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color={SEMANTIC_COLORS.pos} stop-opacity="0.18" />
        <stop offset="100%" stop-color={SEMANTIC_COLORS.pos} stop-opacity="0" />
      </linearGradient>
      <linearGradient id="dl-area-flows-fail" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color={SEMANTIC_COLORS.neg} stop-opacity="0.2" />
        <stop offset="100%" stop-color={SEMANTIC_COLORS.neg} stop-opacity="0" />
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
            const v = child.byBucket[bucket.bucketStart]?.runs ?? 0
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
          {@const top = scaleHeroY(seg.y1, presenter.maxFlows)}
          {@const bot = scaleHeroY(seg.y0, presenter.maxFlows)}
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
      {@const totalPts = presenter.metrics.buckets.map((b, i) => ({
        x: heroPointX(i, presenter.metrics.buckets.length),
        y: scaleHeroY(b.counters.succeeded + b.counters.failed, presenter.maxFlows),
      }))}
      {@const failPts = presenter.metrics.buckets.map((b, i) => ({
        x: heroPointX(i, presenter.metrics.buckets.length),
        y: scaleHeroY(b.counters.failed, presenter.maxFlows),
      }))}
      {@const hasAnyFail = presenter.metrics.buckets.some((b) => b.counters.failed > 0)}
      {@const lastPt = totalPts.at(-1)!}

      <path d={buildMonotoneAreaPath(totalPts, baseY)} fill="url(#dl-area-flows-ok)" />
      <path
        d={buildMonotoneLinePath(totalPts)}
        fill="none"
        stroke={SEMANTIC_COLORS.pos}
        stroke-width="1.5"
        stroke-linecap="round"
        stroke-linejoin="round"
      />

      {#each presenter.metrics.buckets as bucket, idx (bucket.bucketStart)}
        {@const pt = totalPts[idx]!}
        {@const tickH = Math.min(24, (bucket.counters.succeeded / presenter.maxFlows) * 24)}
        {#if tickH > 1}
          <rect
            x={pt.x - 1.5}
            y={baseY - tickH}
            width="3"
            height={tickH}
            rx="1.5"
            fill={SEMANTIC_COLORS.pos}
            opacity="0.32"
          />
        {/if}
      {/each}

      {#if hasAnyFail}
        <path d={buildMonotoneAreaPath(failPts, baseY)} fill="url(#dl-area-flows-fail)" />
        <path
          d={buildMonotoneLinePath(failPts)}
          fill="none"
          stroke={SEMANTIC_COLORS.neg}
          stroke-width="1.25"
          stroke-linecap="round"
          opacity="0.8"
        />
      {/if}

      <circle cx={lastPt.x} cy={lastPt.y} r="3" fill={SEMANTIC_COLORS.pos} />

      {#if presenter.hoveredBucketIdx !== null && totalPts[presenter.hoveredBucketIdx]}
        {@const hp = totalPts[presenter.hoveredBucketIdx]!}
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
        <circle cx={hp.x} cy={hp.y} r="6.5" fill={SEMANTIC_COLORS.pos} opacity="0.2" />
        <circle
          cx={hp.x}
          cy={hp.y}
          r="3"
          fill={SEMANTIC_COLORS.pos}
          stroke="currentColor"
          class="text-card"
          stroke-width="1.5"
        />
      {/if}

      {#each presenter.metrics.buckets as bucket, idx (bucket.bucketStart)}
        {@const pt = totalPts[idx]!}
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
