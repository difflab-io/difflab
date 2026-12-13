<!-- Hero trend chart showing merged pull requests, autorun coverage, and average review cycles over time. -->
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

  <svg viewBox={`0 0 ${CW} ${CH}`} class="h-44 w-full">
    <defs>
      <linearGradient id="dl-area-prs" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color={SEMANTIC_COLORS.violet} stop-opacity="0.18" />
        <stop offset="100%" stop-color={SEMANTIC_COLORS.violet} stop-opacity="0" />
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
            const v = child.byBucket[bucket.bucketStart]?.prsMerged ?? 0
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
          {@const top = scaleHeroY(seg.y1, presenter.maxPrs)}
          {@const bot = scaleHeroY(seg.y0, presenter.maxPrs)}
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
      {@const autoPts = presenter.metrics.buckets.map((b, i) => ({
        x: heroPointX(i, presenter.metrics.buckets.length),
        y: scaleHeroY(b.counters.prsAutorun, presenter.maxPrs),
      }))}
      {@const totalPrPts = presenter.metrics.buckets.map((b, i) => ({
        x: heroPointX(i, presenter.metrics.buckets.length),
        y: scaleHeroY(b.counters.prsMerged, presenter.maxPrs),
      }))}
      {@const hasManual = presenter.metrics.buckets.some(
        (b) => b.counters.prsMerged > b.counters.prsAutorun,
      )}
      {@const lastPt = autoPts.at(-1)!}

      <path d={buildMonotoneAreaPath(autoPts, baseY)} fill="url(#dl-area-prs)" />
      <path
        d={buildMonotoneLinePath(autoPts)}
        fill="none"
        stroke={SEMANTIC_COLORS.violet}
        stroke-width="1.5"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
      {#if hasManual}
        <path
          d={buildMonotoneLinePath(totalPrPts)}
          fill="none"
          stroke={SEMANTIC_COLORS.muted}
          stroke-width="1.25"
          stroke-dasharray="3 3"
          stroke-linecap="round"
        />
      {/if}

      <circle cx={lastPt.x} cy={lastPt.y} r="3" fill={SEMANTIC_COLORS.violet} />

      {#if presenter.hoveredBucketIdx !== null && autoPts[presenter.hoveredBucketIdx]}
        {@const hp = autoPts[presenter.hoveredBucketIdx]!}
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
        <circle cx={hp.x} cy={hp.y} r="6.5" fill={SEMANTIC_COLORS.violet} opacity="0.2" />
        <circle
          cx={hp.x}
          cy={hp.y}
          r="3"
          fill={SEMANTIC_COLORS.violet}
          stroke="currentColor"
          class="text-card"
          stroke-width="1.5"
        />
      {/if}

      {#each presenter.metrics.buckets as bucket, idx (bucket.bucketStart)}
        {@const pt = autoPts[idx]!}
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
