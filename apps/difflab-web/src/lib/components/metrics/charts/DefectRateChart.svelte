<!-- Hero defect-rate chart with a >10% diagonal danger hatch band, bug ticks, and sliced multi-line overlays. -->
<script lang="ts">
  import {
    buildMonotoneLinePath,
    fmtBucketLabel,
    SEMANTIC_COLORS,
    type MetricDelta,
  } from '$lib/metrics/charts.js'
  import {
    dateAnchor,
    deltaGlyph,
    HERO_CHART_GEOMETRY,
    heroPointX,
    scaleHeroY,
    shouldShowDateLabel,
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
        {fmtBucketLabel(hb.bucketStart, presenter.metrics.granularity)} · {(
          presenter.bucketDefectRates[presenter.hoveredBucketIdx] ?? 0
        ).toFixed(1)}% ({hb.counters.defectsCaused} attr)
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

    {#if presenter.metrics.buckets.length > 0}
      {@const stepW = PW / Math.max(1, presenter.metrics.buckets.length)}
      {#each presenter.metrics.buckets as bucket, i (bucket.bucketStart)}
        {@const px = heroPointX(i, presenter.metrics.buckets.length)}
        <rect
          x={Math.max(M.l, px - stepW / 2)}
          y={M.t}
          width={stepW}
          height={PH}
          fill="transparent"
          role="img"
          onmouseenter={() => (presenter.hoveredBucketIdx = i)}
          onmouseleave={() => (presenter.hoveredBucketIdx = null)}
        />
      {/each}
    {/if}

    {#if presenter.effectiveSeriesMode === 'children'}
      {#each presenter.children as child (child.key)}
        {@const segments = presenter.defectChildSegments(child)}
        {@const isHighlighted = presenter.hoveredSeries === child.key}
        {@const seriesOpacity = presenter.hoveredSeries ? (isHighlighted ? 1 : 0.14) : 0.78}
        <g
          role="img"
          opacity={seriesOpacity}
          onmouseenter={() => (presenter.hoveredSeries = child.key)}
          onmouseleave={() => (presenter.hoveredSeries = null)}
        >
          {#each segments as seg, segIdx (`${child.key}-${segIdx}`)}
            {#if seg.length > 1}
              <path
                d={buildMonotoneLinePath(seg)}
                fill="none"
                stroke={child.color}
                stroke-width={isHighlighted ? 2 : 1.4}
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            {/if}
            {#each seg as pt (`${child.key}-${pt.bucketStart}`)}
              <circle
                cx={pt.x}
                cy={pt.y}
                r={isHighlighted ? 3.25 : 2.25}
                fill={child.color}
                stroke="currentColor"
                class="text-card"
                stroke-width="1"
              >
                <title>
                  {child.label} · {fmtBucketLabel(pt.bucketStart, presenter.metrics.granularity)}: {pt.rate.toFixed(
                    1,
                  )}% ({pt.defects.toFixed(1)} / {pt.prs.toFixed(1)} PRs)
                </title>
              </circle>
            {/each}
          {/each}
        </g>
      {/each}
    {/if}

    {#if presenter.metrics.buckets.length > 0}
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
        stroke-width={presenter.effectiveSeriesMode === 'children' ? 1.15 : 1.5}
        stroke-dasharray={presenter.effectiveSeriesMode === 'children' ? '3 3' : undefined}
        stroke-opacity={presenter.effectiveSeriesMode === 'children' ? 0.45 : 1}
        stroke-linecap="round"
        stroke-linejoin="round"
      />
      {#if presenter.effectiveSeriesMode !== 'children'}
        <circle cx={lastPt.x} cy={lastPt.y} r="3" fill={SEMANTIC_COLORS.neg} />
      {/if}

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
