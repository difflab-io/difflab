<!-- Hero defect-rate chart with a >10% diagonal danger hatch band, unsliced trend + bug ticks, and sliced grouped bars. -->
<script lang="ts">
  import {
    buildMonotoneLinePath,
    fmtBucketLabel,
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

  const hoveredSliceBar = $derived.by(() => {
    if (
      presenter.effectiveSeriesMode !== 'children' ||
      presenter.hoveredBucketIdx === null ||
      !presenter.hoveredSeries
    ) {
      return null
    }
    const bucket = presenter.metrics.buckets[presenter.hoveredBucketIdx]
    if (!bucket) return null
    return (
      presenter
        .defectBucketBars(bucket.bucketStart, presenter.hoveredBucketIdx)
        .find((b) => b.key === presenter.hoveredSeries) ?? null
    )
  })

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

  <svg viewBox={`0 0 ${CW} ${CH}`} class="h-44 w-full">
    <defs>
      <pattern id="dl-defect-hatch" patternUnits="userSpaceOnUse" width="6" height="6">
        <path d="M0,6 L6,0" stroke={SEMANTIC_COLORS.neg} stroke-width="0.6" stroke-opacity="0.28" />
      </pattern>
    </defs>

    <rect
      x={M.l}
      y={M.t}
      width={PW}
      height={Math.max(0, presenter.defectThreshY - M.t)}
      fill="url(#dl-defect-hatch)"
    />
    <line
      x1={M.l}
      x2={CW - M.r}
      y1={presenter.defectThreshY}
      y2={presenter.defectThreshY}
      stroke={SEMANTIC_COLORS.warn}
      stroke-dasharray="3 3"
      stroke-opacity="0.55"
    />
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
        {@const bars = presenter.defectBucketBars(bucket.bucketStart, idx)}
        {#each bars as bar (bar.key)}
          <path
            d={stackedBarPath(bar.x, bar.y, bar.w, bar.h, true)}
            fill={bar.color}
            opacity={presenter.seriesOpacity(bar.key)}
            role="img"
            onmouseenter={() => {
              presenter.hoveredSeries = bar.key
              presenter.hoveredBucketIdx = idx
            }}
            onmouseleave={() => {
              presenter.hoveredSeries = null
              presenter.hoveredBucketIdx = null
            }}
          >
            <title>
              {bar.label} · {fmtBucketLabel(bucket.bucketStart, presenter.metrics.granularity)}: {bar.rate.toFixed(
                1,
              )}% ({bar.defects.toFixed(1)} / {bar.prs.toFixed(1)} PRs)
            </title>
          </path>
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
      {@const aggPts = presenter.bucketDefectRates.map((rate, i) => ({
        x: heroPointX(i, presenter.metrics.buckets.length),
        y: scaleHeroY(rate, presenter.maxDefectPct),
      }))}
      {@const aggD = buildMonotoneLinePath(aggPts)}
      {@const lastPt = aggPts.at(-1)!}

      <path
        d={aggD}
        fill="none"
        stroke={SEMANTIC_COLORS.neg}
        stroke-width="1.5"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
      <circle cx={lastPt.x} cy={lastPt.y} r="3" fill={SEMANTIC_COLORS.neg} />

      {#if presenter.hoveredBucketIdx !== null && aggPts[presenter.hoveredBucketIdx]}
        {@const hp = aggPts[presenter.hoveredBucketIdx]!}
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
        <circle cx={hp.x} cy={hp.y} r="6.5" fill={SEMANTIC_COLORS.neg} opacity="0.2" />
        <circle
          cx={hp.x}
          cy={hp.y}
          r="3"
          fill={SEMANTIC_COLORS.neg}
          stroke="currentColor"
          class="text-card"
          stroke-width="1.5"
        />
      {/if}

      {#each presenter.metrics.buckets as bucket, i (bucket.bucketStart)}
        {@const pt = aggPts[i]!}
        {@const stepW = PW / Math.max(1, presenter.metrics.buckets.length)}
        {#if bucket.counters.bugsTracked > 0}
          <rect
            x={pt.x - 1.5}
            y={baseY - Math.min(20, 4 + bucket.counters.bugsTracked * 3.5)}
            width="3"
            height={Math.min(20, 4 + bucket.counters.bugsTracked * 3.5)}
            rx="1.5"
            fill={SEMANTIC_COLORS.warn}
            opacity="0.55"
          />
        {/if}
        <rect
          x={Math.max(M.l, pt.x - stepW / 2)}
          y={M.t}
          width={stepW}
          height={PH}
          fill="transparent"
          role="img"
          onmouseenter={() => (presenter.hoveredBucketIdx = i)}
          onmouseleave={() => (presenter.hoveredBucketIdx = null)}
        />
        {#if shouldShowDateLabel(i, presenter.metrics.buckets.length)}
          <text
            x={pt.x}
            y={CH - 5}
            text-anchor={dateAnchor(i, presenter.metrics.buckets.length)}
            class="fill-muted-foreground/75 font-mono text-[10px]"
          >
            {fmtBucketLabel(bucket.bucketStart, presenter.metrics.granularity)}
          </text>
        {/if}
      {/each}
    {/if}
  </svg>
</div>
