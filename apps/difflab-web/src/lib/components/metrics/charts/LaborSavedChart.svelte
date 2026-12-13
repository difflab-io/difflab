<!-- Hero trend chart showing cumulative and per-period estimated human labor saved (hours or USD) with formula disclosure. -->
<script lang="ts">
  import { Info } from 'lucide-svelte'
  import {
    buildMonotoneAreaPath,
    buildMonotoneLinePath,
    fmtBucketLabel,
    fmtCurrency,
    SEMANTIC_COLORS,
    type MetricDelta,
  } from '$lib/metrics/view-models.js'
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

  <svg viewBox={`0 0 ${CW} ${CH}`} class="h-44 w-full">
    <defs>
      <linearGradient id="dl-area-labor" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color={SEMANTIC_COLORS.pos} stop-opacity="0.16" />
        <stop offset="100%" stop-color={SEMANTIC_COLORS.pos} stop-opacity="0" />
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

    {#if presenter.bucketCumulativeLabor.length > 0}
      {@const baseY = M.t + PH}
      {@const cumPts = presenter.bucketCumulativeLabor.map((c, idx) => ({
        x: heroPointX(idx, presenter.metrics.buckets.length),
        y: scaleHeroY(presenter.laborUnit === 'hours' ? c.hours : c.usd, presenter.maxLaborCum),
      }))}
      {@const lastPt = cumPts.at(-1)!}

      <path d={buildMonotoneAreaPath(cumPts, baseY)} fill="url(#dl-area-labor)" />

      {#each presenter.metrics.buckets as bucket, idx (bucket.bucketStart)}
        {@const cx = cumPts[idx]!.x}
        {@const val =
          presenter.laborUnit === 'hours'
            ? (presenter.bucketLaborSeries[idx]?.hours ?? 0)
            : (presenter.bucketLaborSeries[idx]?.usd ?? 0)}
        {@const top = scaleHeroY(val, presenter.maxLaborCum)}
        <rect
          x={cx - 3}
          y={top}
          width="6"
          height={Math.max(2, baseY - top)}
          fill={SEMANTIC_COLORS.pos}
          opacity="0.28"
          rx="3"
        />
      {/each}

      <path
        d={buildMonotoneLinePath(cumPts)}
        fill="none"
        stroke={SEMANTIC_COLORS.pos}
        stroke-width="1.5"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
      <circle cx={lastPt.x} cy={lastPt.y} r="3" fill={SEMANTIC_COLORS.pos} />

      {#if presenter.hoveredBucketIdx !== null && cumPts[presenter.hoveredBucketIdx]}
        {@const hp = cumPts[presenter.hoveredBucketIdx]!}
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
        {@const pt = cumPts[idx]!}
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
