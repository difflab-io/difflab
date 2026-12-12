<script lang="ts">
  import { goto } from '$app/navigation'
  import { Info } from 'lucide-svelte'
  import type { MetricsApiPayload } from '$lib/server/metrics/service.js'
  import {
    bucketLaborSaved,
    buildChildSeries,
    buildSparklinePath,
    buildTicks,
    computeDiffBlocks,
    computePeriodDelta,
    fmtBucketLabel,
    fmtCompact,
    fmtCurrency,
    fmtInt,
    median,
    niceMax,
    SEMANTIC_COLORS,
    type ChildSeriesSummary,
    type MetricDelta,
  } from './charts.js'
  import { metricsStyles } from './styles.js'

  type Props = {
    metrics: MetricsApiPayload
    owner: string
    workspaceKey?: string | null
    repoFilter?: string | null
    fromDate: string
    toDate: string
  }

  let {
    metrics,
    owner,
    workspaceKey = null,
    repoFilter = null,
    fromDate,
    toDate,
  }: Props = $props()

  // View toggles
  let showFormula = $state(false)
  let seriesMode = $state<'aggregate' | 'children'>('children')
  let costUnit = $state<'usd' | 'tokens'>('usd')
  let laborUnit = $state<'hours' | 'usd'>('hours')
  let scatterPreset = $state<'spend_prs' | 'loc_defect'>('spend_prs')
  let hoveredSeries = $state<string | null>(null)
  let hoveredBucketIdx = $state<number | null>(null)
  let sortCol = $state<'runs' | 'spend' | 'prs' | 'saved' | 'defect' | 'loc'>('runs')
  let sortDir = $state<'desc' | 'asc'>('desc')

  const childGroupBy = $derived<'workspace' | 'repo'>(workspaceKey ? 'repo' : 'workspace')
  const childGroupLabel = $derived(workspaceKey ? 'Repository' : 'Workspace')
  const bucketKeys = $derived(metrics.buckets.map((b) => b.bucketStart))

  const children = $derived(
    repoFilter
      ? []
      : buildChildSeries(
          metrics.recentRuns,
          bucketKeys,
          metrics.granularity,
          childGroupBy,
          metrics.laborSaved.formula,
        ),
  )
  const hasMultipleChildren = $derived(children.length >= 2)
  const effectiveSeriesMode = $derived<'aggregate' | 'children'>(
    hasMultipleChildren ? seriesMode : 'aggregate',
  )

  const totalTokens = $derived(
    metrics.totals.tokensInput + metrics.totals.tokensOutput + metrics.totals.tokensCached,
  )
  const totalSpendUsd = $derived(metrics.totals.costUsdMicros / 1_000_000)
  const hasUsage = $derived(totalTokens > 0 || metrics.totals.costUsdMicros > 0)
  const hasForgePrData = $derived(
    metrics.totals.prsMerged > 0 ||
      metrics.totals.linesAdded > 0 ||
      metrics.totals.linesDeleted > 0,
  )
  const hasBugData = $derived(metrics.totals.bugsTracked > 0 || metrics.totals.defectsCaused > 0)
  const totalDiffBlocks = $derived(
    computeDiffBlocks(metrics.totals.linesAdded, metrics.totals.linesDeleted, 5),
  )

  // Period-over-period deltas (latest bucket vs previous bucket)
  const latestBucket = $derived(metrics.buckets.at(-1) ?? null)
  const prevBucket = $derived(metrics.buckets.length >= 2 ? metrics.buckets.at(-2) ?? null : null)

  const flowsDelta = $derived(
    latestBucket && prevBucket
      ? computePeriodDelta(latestBucket.counters.succeeded, prevBucket.counters.succeeded, 'up-good')
      : null,
  )
  const prsDelta = $derived(
    latestBucket && prevBucket
      ? computePeriodDelta(latestBucket.counters.prsMerged, prevBucket.counters.prsMerged, 'up-good')
      : null,
  )
  const spendDelta = $derived(
    latestBucket && prevBucket
      ? computePeriodDelta(
          latestBucket.counters.costUsdMicros,
          prevBucket.counters.costUsdMicros,
          'up-bad',
        )
      : null,
  )
  const laborDelta = $derived.by(() => {
    if (!latestBucket || !prevBucket) return null
    const cur = bucketLaborSaved(latestBucket, metrics.laborSaved.formula).hours
    const prev = bucketLaborSaved(prevBucket, metrics.laborSaved.formula).hours
    return computePeriodDelta(cur, prev, 'up-good')
  })
  const defectDelta = $derived.by(() => {
    if (!latestBucket || !prevBucket) return null
    const cur =
      latestBucket.counters.prsMerged > 0
        ? latestBucket.counters.defectsCaused / latestBucket.counters.prsMerged
        : 0
    const prev =
      prevBucket.counters.prsMerged > 0
        ? prevBucket.counters.defectsCaused / prevBucket.counters.prsMerged
        : 0
    return computePeriodDelta(cur, prev, 'up-bad')
  })

  // Per-bucket derived arrays for charts & KPI sparklines
  const bucketLaborSeries = $derived(
    metrics.buckets.map((b) => bucketLaborSaved(b, metrics.laborSaved.formula)),
  )
  const bucketCumulativeLabor = $derived.by(() => {
    let accHours = 0
    let accUsd = 0
    return bucketLaborSeries.map((item) => {
      accHours = Math.round((accHours + item.hours) * 10) / 10
      accUsd += item.usd
      return { hours: accHours, usd: accUsd }
    })
  })
  const bucketDefectRates = $derived(
    metrics.buckets.map((b) =>
      b.counters.prsMerged > 0
        ? Math.min(100, (b.counters.defectsCaused / b.counters.prsMerged) * 100)
        : 0,
    ),
  )

  // Chart SVG dimensions (fixed logical viewBox, responsive width)
  const CW = 340
  const CH = 164
  const M = { t: 10, r: 10, b: 22, l: 40 }
  const PW = CW - M.l - M.r
  const PH = CH - M.t - M.b

  function bandX(index: number, count: number): { x: number; w: number; cx: number } {
    const safeCount = Math.max(1, count)
    const step = PW / safeCount
    const barW = Math.min(34, Math.max(8, step * 0.64))
    const cx = M.l + step * index + step / 2
    return { x: cx - barW / 2, w: barW, cx }
  }

  function pointX(index: number, count: number): number {
    if (count <= 1) return M.l + PW / 2
    return M.l + (index / (count - 1)) * PW
  }

  function scaleY(val: number, maxVal: number): number {
    const safeMax = Math.max(1e-6, niceMax(maxVal))
    return M.t + PH - (Math.max(0, val) / safeMax) * PH
  }

  // Max domains per chart
  const maxFlows = $derived(Math.max(1, ...metrics.buckets.map((b) => b.counters.runs)))
  const maxCost = $derived(
    Math.max(
      1,
      ...metrics.buckets.map((b) =>
        costUnit === 'usd'
          ? b.counters.costUsdMicros / 1_000_000
          : b.counters.tokensInput + b.counters.tokensOutput + b.counters.tokensCached,
      ),
    ),
  )
  const maxLaborBucket = $derived(
    Math.max(1, ...bucketLaborSeries.map((l) => (laborUnit === 'hours' ? l.hours : l.usd))),
  )
  const maxLaborCum = $derived(
    Math.max(1, ...bucketCumulativeLabor.map((l) => (laborUnit === 'hours' ? l.hours : l.usd))),
  )
  const maxDefectPct = $derived(
    Math.min(100, Math.max(20, ...bucketDefectRates, ...children.map((c) => c.defectRate * 100))),
  )
  const maxPrs = $derived(
    Math.max(
      1,
      ...metrics.buckets.map((b) =>
        b.counters.prsMerged > 0 ? b.counters.prsMerged : (b.counters.custom.prsLinked ?? 0),
      ),
    ),
  )
  const maxLocHalf = $derived(
    Math.max(
      1,
      ...metrics.buckets.map((b) => Math.max(b.counters.linesAdded, b.counters.linesDeleted)),
    ),
  )
  const defectThreshY = $derived(scaleY(10, maxDefectPct))
  const locZeroY = M.t + PH / 2
  const locDomain = $derived(niceMax(maxLocHalf))

  // Scatter plot geometry
  const SW = 760
  const SH = 250
  const SM = { t: 18, r: 24, b: 30, l: 52 }
  const SPW = SW - SM.l - SM.r
  const SPH = SH - SM.t - SM.b

  const scatterItems = $derived(children.filter((c) => !c.isOther))
  const scatterXMax = $derived(
    niceMax(
      Math.max(
        1,
        ...scatterItems.map((c) => (scatterPreset === 'spend_prs' ? c.costUsd : c.locChurn)),
      ),
    ),
  )
  const scatterYMax = $derived(
    niceMax(
      Math.max(
        scatterPreset === 'spend_prs' ? 2 : 10,
        ...scatterItems.map((c) =>
          scatterPreset === 'spend_prs' ? c.prsMerged : c.defectRate * 100,
        ),
      ),
    ),
  )
  const scatterMedX = $derived(
    median(scatterItems.map((c) => (scatterPreset === 'spend_prs' ? c.costUsd : c.locChurn))),
  )
  const scatterMedY = $derived(
    median(
      scatterItems.map((c) => (scatterPreset === 'spend_prs' ? c.prsMerged : c.defectRate * 100)),
    ),
  )
  const maxScatterLoc = $derived(Math.max(1, ...scatterItems.map((c) => c.locChurn)))
  const scatterMedPx = $derived(scatterX(scatterMedX))
  const scatterMedPy = $derived(scatterY(scatterMedY))

  function scatterX(val: number): number {
    return SM.l + (Math.max(0, val) / Math.max(1e-6, scatterXMax)) * SPW
  }
  function scatterY(val: number): number {
    return SM.t + SPH - (Math.max(0, val) / Math.max(1e-6, scatterYMax)) * SPH
  }
  function bubbleR(locChurn: number): number {
    return 5 + Math.sqrt(Math.max(0, locChurn) / maxScatterLoc) * 13
  }

  // Sorted breakdown rows
  const sortedChildren = $derived.by(() => {
    const list = [...children]
    const mul = sortDir === 'desc' ? -1 : 1
    list.sort((a, b) => {
      const av =
        sortCol === 'runs'
          ? a.runs
          : sortCol === 'spend'
            ? a.costUsd
            : sortCol === 'prs'
              ? a.prsMerged
              : sortCol === 'saved'
                ? a.laborSavedHours
                : sortCol === 'defect'
                  ? a.defectRate
                  : a.locChurn
      const bv =
        sortCol === 'runs'
          ? b.runs
          : sortCol === 'spend'
            ? b.costUsd
            : sortCol === 'prs'
              ? b.prsMerged
              : sortCol === 'saved'
                ? b.laborSavedHours
                : sortCol === 'defect'
                  ? b.defectRate
                  : b.locChurn
      return (av - bv) * mul
    })
    return list
  })

  function toggleSort(col: typeof sortCol) {
    if (sortCol === col) {
      sortDir = sortDir === 'desc' ? 'asc' : 'desc'
    } else {
      sortCol = col
      sortDir = 'desc'
    }
  }

  function childHref(child: ChildSeriesSummary): string | null {
    if (child.isOther) return null
    const params = new URLSearchParams()
    params.set('granularity', metrics.granularity)
    if (fromDate) params.set('from', fromDate)
    if (toDate) params.set('to', toDate)
    if (!workspaceKey) {
      return `/${encodeURIComponent(owner)}/${encodeURIComponent(child.key)}/metrics?${params.toString()}`
    }
    params.set('repoFilter', child.key)
    return `/${encodeURIComponent(owner)}/${encodeURIComponent(workspaceKey)}/metrics?${params.toString()}`
  }

  function seriesOpacity(key: string): number {
    if (!hoveredSeries) return 0.9
    return hoveredSeries === key ? 1 : 0.16
  }

  function deltaClass(delta: MetricDelta): string {
    if (delta.tone === 'pos') return metricsStyles.deltaPos
    if (delta.tone === 'neg') return metricsStyles.deltaNeg
    return metricsStyles.deltaNeutral
  }

  function deltaGlyph(delta: MetricDelta): string {
    if (delta.direction === 'up') return '▲'
    if (delta.direction === 'down') return '▼'
    return '·'
  }
</script>

<!-- 1. Semantic KPI Strip -------------------------------------------------- -->
<div class={metricsStyles.kpiGrid}>
  <!-- Flows Succeeded -->
  <div class={metricsStyles.kpiCard}>
    <div class={metricsStyles.kpiTop}>
      <span class={metricsStyles.kpiLabel}>Flows Succeeded</span>
      {#if flowsDelta}
        <span class={deltaClass(flowsDelta)}>{deltaGlyph(flowsDelta)} {flowsDelta.label}</span>
      {/if}
    </div>
    <div class={metricsStyles.kpiValueRow}>
      <span class={metricsStyles.kpiValuePos}>{fmtInt(metrics.totals.succeeded)}</span>
      {#if metrics.buckets.length > 1}
        <svg width="52" height="18" class="shrink-0" aria-hidden="true">
          <path
            d={buildSparklinePath(metrics.buckets.map((b) => b.counters.succeeded), 52, 18)}
            fill="none"
            stroke={SEMANTIC_COLORS.pos}
            stroke-width="1.5"
          />
        </svg>
      {/if}
    </div>
    <span class={metricsStyles.kpiMeta}>
      {metrics.totals.runs > 0
        ? `${((metrics.totals.succeeded / metrics.totals.runs) * 100).toFixed(1)}% of ${fmtInt(metrics.totals.runs)} runs`
        : 'No runs'}
    </span>
  </div>

  <!-- PRs Merged -->
  <div class={metricsStyles.kpiCard}>
    <div class={metricsStyles.kpiTop}>
      <span class={metricsStyles.kpiLabel}>PRs Merged</span>
      {#if prsDelta && hasForgePrData}
        <span class={deltaClass(prsDelta)}>{deltaGlyph(prsDelta)} {prsDelta.label}</span>
      {/if}
    </div>
    <div class={metricsStyles.kpiValueRow}>
      <span class={hasForgePrData ? metricsStyles.kpiValueAccent : metricsStyles.kpiValue}>
        {hasForgePrData ? fmtInt(metrics.totals.prsMerged) : '—'}
      </span>
      {#if metrics.buckets.length > 1 && hasForgePrData}
        <svg width="52" height="18" class="shrink-0" aria-hidden="true">
          <path
            d={buildSparklinePath(metrics.buckets.map((b) => b.counters.prsMerged), 52, 18)}
            fill="none"
            stroke={SEMANTIC_COLORS.violet}
            stroke-width="1.5"
          />
        </svg>
      {/if}
    </div>
    <span class={metricsStyles.kpiMeta}>
      {hasForgePrData
        ? `${(metrics.autorunRate * 100).toFixed(0)}% autorun · ${metrics.avgReviewCycles.toFixed(1)} rev cycles`
        : 'No merged PR data'}
    </span>
  </div>

  <!-- LOC Changed (Git-diff styled) -->
  <div class={metricsStyles.kpiCard}>
    <div class={metricsStyles.kpiTop}>
      <span class={metricsStyles.kpiLabel}>LOC Changed</span>
      {#if hasForgePrData}
        <span class={metricsStyles.diffBlocks} aria-label="Git diff ratio">
          {#each Array(totalDiffBlocks.green) as _, i (`g-${i}`)}
            <span class={metricsStyles.diffBlockAdd}></span>
          {/each}
          {#each Array(totalDiffBlocks.red) as _, i (`r-${i}`)}
            <span class={metricsStyles.diffBlockDel}></span>
          {/each}
          {#each Array(totalDiffBlocks.muted) as _, i (`m-${i}`)}
            <span class={metricsStyles.diffBlockMuted}></span>
          {/each}
        </span>
      {/if}
    </div>
    {#if hasForgePrData}
      <div class="flex flex-wrap items-baseline gap-1.5 font-mono text-sm leading-tight">
        <span class={metricsStyles.diffAdd}>+{fmtInt(metrics.totals.linesAdded)}</span>
        <span class={metricsStyles.diffDel}>-{fmtInt(metrics.totals.linesDeleted)}</span>
      </div>
      <span class={metricsStyles.kpiMeta}>
        Net {metrics.totals.linesAdded - metrics.totals.linesDeleted >= 0 ? '+' : ''}
        {fmtInt(metrics.totals.linesAdded - metrics.totals.linesDeleted)} lines
      </span>
    {:else}
      <span class={metricsStyles.kpiValue}>—</span>
      <span class={metricsStyles.kpiMeta}>No PR diff stats</span>
    {/if}
  </div>

  <!-- Defect Rate -->
  <div class={metricsStyles.kpiCard}>
    <div class={metricsStyles.kpiTop}>
      <span class={metricsStyles.kpiLabel}>Defect Rate</span>
      {#if defectDelta && hasBugData}
        <span class={deltaClass(defectDelta)}>{deltaGlyph(defectDelta)} {defectDelta.label}</span>
      {/if}
    </div>
    <div class={metricsStyles.kpiValueRow}>
      <span
        class={hasBugData
          ? metrics.defectRate > 0.1
            ? metricsStyles.kpiValueNeg
            : metrics.defectRate > 0.05
              ? metricsStyles.kpiValueWarn
              : metricsStyles.kpiValuePos
          : metricsStyles.kpiValue}
      >
        {hasBugData ? `${(metrics.defectRate * 100).toFixed(1)}%` : '—'}
      </span>
      {#if metrics.buckets.length > 1 && hasBugData}
        <svg width="52" height="18" class="shrink-0" aria-hidden="true">
          <path
            d={buildSparklinePath(bucketDefectRates, 52, 18)}
            fill="none"
            stroke={SEMANTIC_COLORS.neg}
            stroke-width="1.5"
          />
        </svg>
      {/if}
    </div>
    <span class={metricsStyles.kpiMeta}>
      {hasBugData
        ? `${metrics.totals.bugsTracked} bugs · ${metrics.totals.defectsCaused} attributed`
        : 'No tracked bugs'}
    </span>
  </div>

  <!-- Total Spend -->
  <div class={metricsStyles.kpiCard}>
    <div class={metricsStyles.kpiTop}>
      <span class={metricsStyles.kpiLabel}>Total Spend</span>
      {#if spendDelta && hasUsage}
        <span class={deltaClass(spendDelta)}>{deltaGlyph(spendDelta)} {spendDelta.label}</span>
      {/if}
    </div>
    <div class={metricsStyles.kpiValueRow}>
      <span class={hasUsage ? metricsStyles.kpiValueSky : metricsStyles.kpiValue}>
        {hasUsage ? fmtCurrency(totalSpendUsd) : '—'}
      </span>
      {#if metrics.buckets.length > 1 && hasUsage}
        <svg width="52" height="18" class="shrink-0" aria-hidden="true">
          <path
            d={buildSparklinePath(
              metrics.buckets.map((b) => b.counters.costUsdMicros / 1_000_000),
              52,
              18,
            )}
            fill="none"
            stroke={SEMANTIC_COLORS.sky}
            stroke-width="1.5"
          />
        </svg>
      {/if}
    </div>
    <span class={metricsStyles.kpiMeta}>
      {hasUsage ? `${fmtCompact(totalTokens)} tokens` : 'No usage captured'}
    </span>
  </div>

  <!-- Labor Saved -->
  <div class={metricsStyles.kpiCard}>
    <div class={metricsStyles.kpiTop}>
      <span class={metricsStyles.kpiLabel}>Labor Saved</span>
      <div class="flex items-center gap-1">
        {#if laborDelta}
          <span class={deltaClass(laborDelta)}>{deltaGlyph(laborDelta)} {laborDelta.label}</span>
        {/if}
        <button
          type="button"
          aria-label="Labor saved formula"
          class="cursor-pointer text-muted-foreground hover:text-foreground"
          onclick={() => (showFormula = !showFormula)}
        >
          <Info class="size-3" />
        </button>
      </div>
    </div>
    <div class={metricsStyles.kpiValueRow}>
      <span class={metricsStyles.kpiValuePos}>{metrics.laborSaved.hours}h</span>
      {#if metrics.buckets.length > 1}
        <svg width="52" height="18" class="shrink-0" aria-hidden="true">
          <path
            d={buildSparklinePath(bucketLaborSeries.map((l) => l.hours), 52, 18)}
            fill="none"
            stroke={SEMANTIC_COLORS.pos}
            stroke-width="1.5"
          />
        </svg>
      {/if}
    </div>
    <span class={metricsStyles.kpiMeta}>
      ~{fmtCurrency(metrics.laborSaved.usd)} at ${metrics.laborSaved.formula.hourlyRateUsd}/hr
    </span>
  </div>
</div>

{#if showFormula}
  <div class={metricsStyles.panel}>
    <div class={metricsStyles.panelBody}>
      <p class="font-mono text-[11px] text-muted-foreground">
        Formula (derived at query time, never from CI runtime): succeeded flow runs × baseline
        minutes ({JSON.stringify(metrics.laborSaved.formula.flowMinutes)}) + autorun LOC ×
        {metrics.laborSaved.formula.minutesPer100Loc} min / 100 LOC, valued at $
        {metrics.laborSaved.formula.hourlyRateUsd}/hr.
      </p>
    </div>
  </div>
{/if}

<!-- Shared Series Mode + Color Legend (only when parent has >= 2 children) --- -->
{#if hasMultipleChildren}
  <div class="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/20 px-2.5 py-1">
    <div class="flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
      <span class="uppercase tracking-wider text-muted-foreground">Series:</span>
      <div class={metricsStyles.segmented}>
        <button
          type="button"
          class={effectiveSeriesMode === 'children'
            ? metricsStyles.segmentedItemActive
            : metricsStyles.segmentedItem}
          onclick={() => (seriesMode = 'children')}
        >
          By {childGroupLabel}
        </button>
        <button
          type="button"
          class={effectiveSeriesMode === 'aggregate'
            ? metricsStyles.segmentedItemActive
            : metricsStyles.segmentedItem}
          onclick={() => (seriesMode = 'aggregate')}
        >
          Status
        </button>
      </div>
    </div>

    <div class="flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
      {#each children as child (child.key)}
        <button
          type="button"
          class={metricsStyles.legendChip}
          style={`opacity: ${hoveredSeries && hoveredSeries !== child.key ? 0.35 : 1}`}
          onmouseenter={() => (hoveredSeries = child.key)}
          onmouseleave={() => (hoveredSeries = null)}
          onclick={() => {
            const href = childHref(child)
            if (href) void goto(href)
          }}
        >
          <span class="inline-block size-2 rounded-full" style={`background: ${child.color}`}></span>
          <span class="text-foreground">{child.label}</span>
          <span class="text-muted-foreground">({child.runs})</span>
        </button>
      {/each}
    </div>
  </div>
{/if}

<!-- 2. Six Interactive SVG Time-Series Charts ------------------------------ -->
<div class={metricsStyles.chartsGrid}>
  <!-- Chart 1: Flows / time -->
  <div class={metricsStyles.chartCard}>
    <div class={metricsStyles.chartHeader}>
      <span class={metricsStyles.chartTitle}>Flows / {metrics.granularity}</span>
      <span class={metricsStyles.chartSub}>
        {#if hoveredBucketIdx !== null && metrics.buckets[hoveredBucketIdx]}
          {@const hb = metrics.buckets[hoveredBucketIdx]!}
          {fmtBucketLabel(hb.bucketStart, metrics.granularity)}: {hb.counters.succeeded} ok · {hb.counters.failed} fail
        {:else}
          {effectiveSeriesMode === 'children' ? `Stacked by ${childGroupLabel.toLowerCase()}` : 'Succeeded vs failed'}
        {/if}
      </span>
    </div>
    <div class={metricsStyles.chartBody}>
      <svg viewBox={`0 0 ${CW} ${CH}`} class="h-40 w-full">
        {#each buildTicks(maxFlows, 4) as tick (tick)}
          {@const y = scaleY(tick, maxFlows)}
          <line
            x1={M.l}
            x2={CW - M.r}
            y1={y}
            y2={y}
            stroke="currentColor"
            class="text-border"
            stroke-opacity="0.55"
            shape-rendering="crispEdges"
          />
          <text
            x={M.l - 5}
            y={y + 3}
            text-anchor="end"
            class="fill-muted-foreground font-mono text-[9px]"
          >
            {Math.round(tick)}
          </text>
        {/each}

        {#each metrics.buckets as bucket, idx (bucket.bucketStart)}
          {@const bx = bandX(idx, metrics.buckets.length)}
          {#if effectiveSeriesMode === 'children'}
            {@const stacked = children.reduce(
              (acc, child) => {
                const v = child.byBucket[bucket.bucketStart]?.runs ?? 0
                const prevSum = acc.sum
                acc.sum += v
                acc.segs.push({ key: child.key, color: child.color, y0: prevSum, y1: acc.sum, v })
                return acc
              },
              { sum: 0, segs: [] as Array<{ key: string; color: string; y0: number; y1: number; v: number }> },
            )}
            {#each stacked.segs as seg (seg.key)}
              {#if seg.v > 0}
                {@const top = scaleY(seg.y1, maxFlows)}
                {@const bot = scaleY(seg.y0, maxFlows)}
                <rect
                  x={bx.x}
                  y={top}
                  width={bx.w}
                  height={Math.max(1, bot - top)}
                  fill={seg.color}
                  opacity={seriesOpacity(seg.key)}
                  rx="1"
                  role="img"
                  onmouseenter={() => {
                    hoveredSeries = seg.key
                    hoveredBucketIdx = idx
                  }}
                  onmouseleave={() => {
                    hoveredSeries = null
                    hoveredBucketIdx = null
                  }}
                />
              {/if}
            {/each}
          {:else}
            {@const okTop = scaleY(bucket.counters.succeeded, maxFlows)}
            {@const baseY = scaleY(0, maxFlows)}
            {@const failTop = scaleY(bucket.counters.succeeded + bucket.counters.failed, maxFlows)}
            <rect
              x={bx.x}
              y={okTop}
              width={bx.w}
              height={Math.max(0, baseY - okTop)}
              fill={SEMANTIC_COLORS.pos}
              opacity="0.82"
              rx="1"
              role="img"
              onmouseenter={() => (hoveredBucketIdx = idx)}
              onmouseleave={() => (hoveredBucketIdx = null)}
            />
            {#if bucket.counters.failed > 0}
              <rect
                x={bx.x}
                y={failTop}
                width={bx.w}
                height={Math.max(1, okTop - failTop)}
                fill={SEMANTIC_COLORS.neg}
                opacity="0.9"
                rx="1"
                role="img"
                onmouseenter={() => (hoveredBucketIdx = idx)}
                onmouseleave={() => (hoveredBucketIdx = null)}
              />
            {/if}
          {/if}
          <text
            x={bx.cx}
            y={CH - 5}
            text-anchor="middle"
            class="fill-muted-foreground font-mono text-[9px]"
          >
            {fmtBucketLabel(bucket.bucketStart, metrics.granularity)}
          </text>
        {/each}
      </svg>
    </div>
  </div>

  <!-- Chart 2: Cost / time -->
  <div class={metricsStyles.chartCard}>
    <div class={metricsStyles.chartHeader}>
      <span class={metricsStyles.chartTitle}>Spend / {metrics.granularity}</span>
      <div class="flex items-center gap-1.5">
        {#if hoveredBucketIdx !== null && metrics.buckets[hoveredBucketIdx]}
          {@const hb = metrics.buckets[hoveredBucketIdx]!}
          <span class={metricsStyles.chartSub}>
            {costUnit === 'usd'
              ? fmtCurrency(hb.counters.costUsdMicros / 1_000_000)
              : fmtCompact(
                  hb.counters.tokensInput + hb.counters.tokensOutput + hb.counters.tokensCached,
                )}
          </span>
        {/if}
        <div class={metricsStyles.segmented}>
          <button
            type="button"
            class={costUnit === 'usd'
              ? metricsStyles.segmentedItemActive
              : metricsStyles.segmentedItem}
            onclick={() => (costUnit = 'usd')}
          >
            $
          </button>
          <button
            type="button"
            class={costUnit === 'tokens'
              ? metricsStyles.segmentedItemActive
              : metricsStyles.segmentedItem}
            onclick={() => (costUnit = 'tokens')}
          >
            Tok
          </button>
        </div>
      </div>
    </div>
    <div class={metricsStyles.chartBody}>
      <svg viewBox={`0 0 ${CW} ${CH}`} class="h-40 w-full">
        {#each buildTicks(maxCost, 4) as tick (tick)}
          {@const y = scaleY(tick, maxCost)}
          <line
            x1={M.l}
            x2={CW - M.r}
            y1={y}
            y2={y}
            stroke="currentColor"
            class="text-border"
            stroke-opacity="0.55"
            shape-rendering="crispEdges"
          />
          <text
            x={M.l - 5}
            y={y + 3}
            text-anchor="end"
            class="fill-muted-foreground font-mono text-[9px]"
          >
            {costUnit === 'usd' ? fmtCurrency(tick) : fmtCompact(tick)}
          </text>
        {/each}

        {#if effectiveSeriesMode === 'children'}
          {#each metrics.buckets as bucket, idx (bucket.bucketStart)}
            {@const bx = bandX(idx, metrics.buckets.length)}
            {@const stacked = children.reduce(
              (acc, child) => {
                const cb = child.byBucket[bucket.bucketStart]
                const v = cb ? (costUnit === 'usd' ? cb.costUsd : cb.tokens) : 0
                const prevSum = acc.sum
                acc.sum += v
                acc.segs.push({ key: child.key, color: child.color, y0: prevSum, y1: acc.sum, v })
                return acc
              },
              { sum: 0, segs: [] as Array<{ key: string; color: string; y0: number; y1: number; v: number }> },
            )}
            {#each stacked.segs as seg (seg.key)}
              {#if seg.v > 0}
                {@const top = scaleY(seg.y1, maxCost)}
                {@const bot = scaleY(seg.y0, maxCost)}
                <rect
                  x={bx.x}
                  y={top}
                  width={bx.w}
                  height={Math.max(1, bot - top)}
                  fill={seg.color}
                  opacity={seriesOpacity(seg.key)}
                  rx="1"
                  role="img"
                  onmouseenter={() => {
                    hoveredSeries = seg.key
                    hoveredBucketIdx = idx
                  }}
                  onmouseleave={() => {
                    hoveredSeries = null
                    hoveredBucketIdx = null
                  }}
                />
              {/if}
            {/each}
            <text
              x={bx.cx}
              y={CH - 5}
              text-anchor="middle"
              class="fill-muted-foreground font-mono text-[9px]"
            >
              {fmtBucketLabel(bucket.bucketStart, metrics.granularity)}
            </text>
          {/each}
        {:else if metrics.buckets.length > 0}
          {@const pts = metrics.buckets.map((b, i) => ({
            x: pointX(i, metrics.buckets.length),
            y: scaleY(
              costUnit === 'usd'
                ? b.counters.costUsdMicros / 1_000_000
                : b.counters.tokensInput + b.counters.tokensOutput + b.counters.tokensCached,
              maxCost,
            ),
            b,
            i,
          }))}
          {@const lineD = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x},${p.y}`).join(' ')}
          {@const baseY = scaleY(0, maxCost)}
          {@const areaD = `${lineD} L${pts.at(-1)!.x},${baseY} L${pts[0]!.x},${baseY} Z`}
          <path d={areaD} fill={SEMANTIC_COLORS.sky} fill-opacity="0.16" />
          <path d={lineD} fill="none" stroke={SEMANTIC_COLORS.sky} stroke-width="1.75" />
          {#each pts as p (p.b.bucketStart)}
            <circle
              cx={p.x}
              cy={p.y}
              r={hoveredBucketIdx === p.i ? 4 : 2.5}
              fill={SEMANTIC_COLORS.sky}
              role="img"
              onmouseenter={() => (hoveredBucketIdx = p.i)}
              onmouseleave={() => (hoveredBucketIdx = null)}
            />
            <text
              x={p.x}
              y={CH - 5}
              text-anchor="middle"
              class="fill-muted-foreground font-mono text-[9px]"
            >
              {fmtBucketLabel(p.b.bucketStart, metrics.granularity)}
            </text>
          {/each}
        {/if}
      </svg>
    </div>
  </div>

  <!-- Chart 3: Labor Saved / time -->
  <div class={metricsStyles.chartCard}>
    <div class={metricsStyles.chartHeader}>
      <span class={metricsStyles.chartTitle}>Time Saved / {metrics.granularity}</span>
      <div class="flex items-center gap-1.5">
        {#if hoveredBucketIdx !== null && bucketLaborSeries[hoveredBucketIdx]}
          {@const hl = bucketLaborSeries[hoveredBucketIdx]!}
          <span class={metricsStyles.chartSub}>
            {laborUnit === 'hours' ? `${hl.hours}h` : fmtCurrency(hl.usd)}
          </span>
        {/if}
        <div class={metricsStyles.segmented}>
          <button
            type="button"
            class={laborUnit === 'hours'
              ? metricsStyles.segmentedItemActive
              : metricsStyles.segmentedItem}
            onclick={() => (laborUnit = 'hours')}
          >
            Hrs
          </button>
          <button
            type="button"
            class={laborUnit === 'usd'
              ? metricsStyles.segmentedItemActive
              : metricsStyles.segmentedItem}
            onclick={() => (laborUnit = 'usd')}
          >
            $
          </button>
        </div>
      </div>
    </div>
    <div class={metricsStyles.chartBody}>
      <svg viewBox={`0 0 ${CW} ${CH}`} class="h-40 w-full">
        {#each buildTicks(maxLaborCum, 4) as tick (tick)}
          {@const y = scaleY(tick, maxLaborCum)}
          <line
            x1={M.l}
            x2={CW - M.r}
            y1={y}
            y2={y}
            stroke="currentColor"
            class="text-border"
            stroke-opacity="0.55"
            shape-rendering="crispEdges"
          />
          <text
            x={M.l - 5}
            y={y + 3}
            text-anchor="end"
            class="fill-muted-foreground font-mono text-[9px]"
          >
            {laborUnit === 'hours' ? `${Math.round(tick)}h` : fmtCurrency(tick)}
          </text>
        {/each}

        {#each metrics.buckets as bucket, idx (bucket.bucketStart)}
          {@const bx = bandX(idx, metrics.buckets.length)}
          {@const val =
            laborUnit === 'hours'
              ? (bucketLaborSeries[idx]?.hours ?? 0)
              : (bucketLaborSeries[idx]?.usd ?? 0)}
          {@const top = scaleY(val, maxLaborCum)}
          {@const baseY = scaleY(0, maxLaborCum)}
          <rect
            x={bx.x}
            y={top}
            width={bx.w}
            height={Math.max(1, baseY - top)}
            fill={SEMANTIC_COLORS.pos}
            opacity="0.45"
            rx="1"
            role="img"
            onmouseenter={() => (hoveredBucketIdx = idx)}
            onmouseleave={() => (hoveredBucketIdx = null)}
          />
          <text
            x={bx.cx}
            y={CH - 5}
            text-anchor="middle"
            class="fill-muted-foreground font-mono text-[9px]"
          >
            {fmtBucketLabel(bucket.bucketStart, metrics.granularity)}
          </text>
        {/each}

        {#if bucketCumulativeLabor.length > 0}
          {@const cumD = bucketCumulativeLabor
            .map((c, idx) => {
              const bx = bandX(idx, metrics.buckets.length)
              const v = laborUnit === 'hours' ? c.hours : c.usd
              return `${idx === 0 ? 'M' : 'L'}${bx.cx},${scaleY(v, maxLaborCum)}`
            })
            .join(' ')}
          <path d={cumD} fill="none" stroke={SEMANTIC_COLORS.pos} stroke-width="1.75" />
          {#each bucketCumulativeLabor as c, idx (metrics.buckets[idx]?.bucketStart ?? idx)}
            {@const bx = bandX(idx, metrics.buckets.length)}
            {@const v = laborUnit === 'hours' ? c.hours : c.usd}
            <circle cx={bx.cx} cy={scaleY(v, maxLaborCum)} r="2.5" fill={SEMANTIC_COLORS.pos} />
          {/each}
        {/if}
      </svg>
    </div>
  </div>

  <!-- Chart 4: Defect Rate / time (never stacked — multi-line + threshold band) -->
  <div class={metricsStyles.chartCard}>
    <div class={metricsStyles.chartHeader}>
      <span class={metricsStyles.chartTitle}>Defect Rate / {metrics.granularity}</span>
      <span class={metricsStyles.chartSub}>
        {#if hoveredBucketIdx !== null && metrics.buckets[hoveredBucketIdx]}
          {@const hb = metrics.buckets[hoveredBucketIdx]!}
          {(bucketDefectRates[hoveredBucketIdx] ?? 0).toFixed(1)}% ({hb.counters.defectsCaused} defects)
        {:else}
          10% target band · dots = bugs
        {/if}
      </span>
    </div>
    <div class={metricsStyles.chartBody}>
      <svg viewBox={`0 0 ${CW} ${CH}`} class="h-40 w-full">
        <!-- >10% warning threshold band -->
        <rect
          x={M.l}
          y={M.t}
          width={PW}
          height={Math.max(0, defectThreshY - M.t)}
          fill={SEMANTIC_COLORS.warn}
          fill-opacity="0.08"
        />
        <line
          x1={M.l}
          x2={CW - M.r}
          y1={defectThreshY}
          y2={defectThreshY}
          stroke={SEMANTIC_COLORS.warn}
          stroke-dasharray="3 3"
          stroke-opacity="0.6"
        />

        {#each buildTicks(maxDefectPct, 4) as tick (tick)}
          {@const y = scaleY(tick, maxDefectPct)}
          <line
            x1={M.l}
            x2={CW - M.r}
            y1={y}
            y2={y}
            stroke="currentColor"
            class="text-border"
            stroke-opacity="0.45"
            shape-rendering="crispEdges"
          />
          <text
            x={M.l - 5}
            y={y + 3}
            text-anchor="end"
            class="fill-muted-foreground font-mono text-[9px]"
          >
            {Math.round(tick)}%
          </text>
        {/each}

        <!-- Multi-line child series (never stacked for ratio metrics) -->
        {#if effectiveSeriesMode === 'children'}
          {#each children as child (child.key)}
            {@const childD = metrics.buckets
              .map((b, i) => {
                const cb = child.byBucket[b.bucketStart]
                const rate =
                  cb && cb.prsMerged > 0 ? Math.min(100, (cb.defectsCaused / cb.prsMerged) * 100) : 0
                return `${i === 0 ? 'M' : 'L'}${pointX(i, metrics.buckets.length)},${scaleY(rate, maxDefectPct)}`
              })
              .join(' ')}
            <path
              d={childD}
              fill="none"
              stroke={child.color}
              stroke-width={hoveredSeries === child.key ? 2 : 1.15}
              opacity={hoveredSeries ? (hoveredSeries === child.key ? 1 : 0.14) : 0.55}
              role="img"
              onmouseenter={() => (hoveredSeries = child.key)}
              onmouseleave={() => (hoveredSeries = null)}
            />
          {/each}
        {/if}

        <!-- Aggregate defect rate line -->
        {#if metrics.buckets.length > 0}
          {@const aggD = bucketDefectRates
            .map(
              (rate, i) =>
                `${i === 0 ? 'M' : 'L'}${pointX(i, metrics.buckets.length)},${scaleY(rate, maxDefectPct)}`,
            )
            .join(' ')}
          <path d={aggD} fill="none" stroke={SEMANTIC_COLORS.neg} stroke-width="2" />
          {#each metrics.buckets as bucket, i (bucket.bucketStart)}
            {@const px = pointX(i, metrics.buckets.length)}
            {@const py = scaleY(bucketDefectRates[i] ?? 0, maxDefectPct)}
            <circle
              cx={px}
              cy={py}
              r={hoveredBucketIdx === i ? 4 : 2.5}
              fill={SEMANTIC_COLORS.neg}
              role="img"
              onmouseenter={() => (hoveredBucketIdx = i)}
              onmouseleave={() => (hoveredBucketIdx = null)}
            />
            {#if bucket.counters.bugsTracked > 0}
              <circle
                cx={px}
                cy={scaleY(0, maxDefectPct) - 4}
                r={Math.min(6, 2 + bucket.counters.bugsTracked * 0.7)}
                fill={SEMANTIC_COLORS.warn}
                fill-opacity="0.75"
              />
            {/if}
            <text
              x={px}
              y={CH - 5}
              text-anchor="middle"
              class="fill-muted-foreground font-mono text-[9px]"
            >
              {fmtBucketLabel(bucket.bucketStart, metrics.granularity)}
            </text>
          {/each}
        {/if}
      </svg>
    </div>
  </div>

  <!-- Chart 5: PRs Merged / time -->
  <div class={metricsStyles.chartCard}>
    <div class={metricsStyles.chartHeader}>
      <span class={metricsStyles.chartTitle}>PRs Merged / {metrics.granularity}</span>
      <span class={metricsStyles.chartSub}>
        {#if hoveredBucketIdx !== null && metrics.buckets[hoveredBucketIdx]}
          {@const hb = metrics.buckets[hoveredBucketIdx]!}
          {hb.counters.prsMerged} merged ({hb.counters.prsAutorun} autorun)
        {:else}
          {effectiveSeriesMode === 'children' ? `Stacked by ${childGroupLabel.toLowerCase()}` : 'Autorun vs manual'}
        {/if}
      </span>
    </div>
    <div class={metricsStyles.chartBody}>
      <svg viewBox={`0 0 ${CW} ${CH}`} class="h-40 w-full">
        {#each buildTicks(maxPrs, 4) as tick (tick)}
          {@const y = scaleY(tick, maxPrs)}
          <line
            x1={M.l}
            x2={CW - M.r}
            y1={y}
            y2={y}
            stroke="currentColor"
            class="text-border"
            stroke-opacity="0.55"
            shape-rendering="crispEdges"
          />
          <text
            x={M.l - 5}
            y={y + 3}
            text-anchor="end"
            class="fill-muted-foreground font-mono text-[9px]"
          >
            {Math.round(tick)}
          </text>
        {/each}

        {#each metrics.buckets as bucket, idx (bucket.bucketStart)}
          {@const bx = bandX(idx, metrics.buckets.length)}
          {#if effectiveSeriesMode === 'children'}
            {@const stacked = children.reduce(
              (acc, child) => {
                const v = child.byBucket[bucket.bucketStart]?.prsMerged ?? 0
                const prevSum = acc.sum
                acc.sum += v
                acc.segs.push({ key: child.key, color: child.color, y0: prevSum, y1: acc.sum, v })
                return acc
              },
              { sum: 0, segs: [] as Array<{ key: string; color: string; y0: number; y1: number; v: number }> },
            )}
            {#each stacked.segs as seg (seg.key)}
              {#if seg.v > 0}
                {@const top = scaleY(seg.y1, maxPrs)}
                {@const bot = scaleY(seg.y0, maxPrs)}
                <rect
                  x={bx.x}
                  y={top}
                  width={bx.w}
                  height={Math.max(1, bot - top)}
                  fill={seg.color}
                  opacity={seriesOpacity(seg.key)}
                  rx="1"
                  role="img"
                  onmouseenter={() => {
                    hoveredSeries = seg.key
                    hoveredBucketIdx = idx
                  }}
                  onmouseleave={() => {
                    hoveredSeries = null
                    hoveredBucketIdx = null
                  }}
                />
              {/if}
            {/each}
          {:else}
            {@const autoTop = scaleY(bucket.counters.prsAutorun, maxPrs)}
            {@const baseY = scaleY(0, maxPrs)}
            {@const manualCount = Math.max(0, bucket.counters.prsMerged - bucket.counters.prsAutorun)}
            {@const totalTop = scaleY(bucket.counters.prsAutorun + manualCount, maxPrs)}
            <rect
              x={bx.x}
              y={autoTop}
              width={bx.w}
              height={Math.max(0, baseY - autoTop)}
              fill={SEMANTIC_COLORS.violet}
              opacity="0.85"
              rx="1"
              role="img"
              onmouseenter={() => (hoveredBucketIdx = idx)}
              onmouseleave={() => (hoveredBucketIdx = null)}
            />
            {#if manualCount > 0}
              <rect
                x={bx.x}
                y={totalTop}
                width={bx.w}
                height={Math.max(1, autoTop - totalTop)}
                fill={SEMANTIC_COLORS.muted}
                opacity="0.7"
                rx="1"
              />
            {/if}
          {/if}
          <text
            x={bx.cx}
            y={CH - 5}
            text-anchor="middle"
            class="fill-muted-foreground font-mono text-[9px]"
          >
            {fmtBucketLabel(bucket.bucketStart, metrics.granularity)}
          </text>
        {/each}
      </svg>
    </div>
  </div>

  <!-- Chart 6: LOC Deltas / time (Git-diff diverging +/- bars + net line) -->
  <div class={metricsStyles.chartCard}>
    <div class={metricsStyles.chartHeader}>
      <span class={metricsStyles.chartTitle}>LOC Deltas / {metrics.granularity}</span>
      <span class={metricsStyles.chartSub}>
        {#if hoveredBucketIdx !== null && metrics.buckets[hoveredBucketIdx]}
          {@const hb = metrics.buckets[hoveredBucketIdx]!}
          <span class={metricsStyles.diffAdd}>+{fmtCompact(hb.counters.linesAdded)}</span>
          {' / '}
          <span class={metricsStyles.diffDel}>-{fmtCompact(hb.counters.linesDeleted)}</span>
        {:else}
          <span class={metricsStyles.diffAdd}>+add</span> /
          <span class={metricsStyles.diffDel}>-del</span> · net line
        {/if}
      </span>
    </div>
    <div class={metricsStyles.chartBody}>
      <svg viewBox={`0 0 ${CW} ${CH}`} class="h-40 w-full">
        <!-- Top (+max), Zero, Bottom (-max) -->
        <line
          x1={M.l}
          x2={CW - M.r}
          y1={M.t}
          y2={M.t}
          stroke="currentColor"
          class="text-border"
          stroke-opacity="0.45"
          shape-rendering="crispEdges"
        />
        <line
          x1={M.l}
          x2={CW - M.r}
          y1={locZeroY}
          y2={locZeroY}
          stroke="currentColor"
          class="text-foreground"
          stroke-opacity="0.3"
          shape-rendering="crispEdges"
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
        <text
          x={M.l - 5}
          y={M.t + 3}
          text-anchor="end"
          class="fill-emerald-600 font-mono text-[9px] dark:fill-emerald-400"
        >
          +{fmtCompact(locDomain)}
        </text>
        <text
          x={M.l - 5}
          y={locZeroY + 3}
          text-anchor="end"
          class="fill-muted-foreground font-mono text-[9px]"
        >
          0
        </text>
        <text
          x={M.l - 5}
          y={M.t + PH + 3}
          text-anchor="end"
          class="fill-rose-600 font-mono text-[9px] dark:fill-rose-400"
        >
          -{fmtCompact(locDomain)}
        </text>

        {#each metrics.buckets as bucket, idx (bucket.bucketStart)}
          {@const bx = bandX(idx, metrics.buckets.length)}
          {@const addH = (bucket.counters.linesAdded / locDomain) * (PH / 2)}
          {@const delH = (bucket.counters.linesDeleted / locDomain) * (PH / 2)}
          <rect
            x={bx.x}
            y={locZeroY - addH}
            width={bx.w}
            height={Math.max(0, addH)}
            fill={SEMANTIC_COLORS.pos}
            opacity="0.82"
            rx="1"
            role="img"
            onmouseenter={() => (hoveredBucketIdx = idx)}
            onmouseleave={() => (hoveredBucketIdx = null)}
          />
          <rect
            x={bx.x}
            y={locZeroY}
            width={bx.w}
            height={Math.max(0, delH)}
            fill={SEMANTIC_COLORS.neg}
            opacity="0.82"
            rx="1"
            role="img"
            onmouseenter={() => (hoveredBucketIdx = idx)}
            onmouseleave={() => (hoveredBucketIdx = null)}
          />
          <text
            x={bx.cx}
            y={CH - 5}
            text-anchor="middle"
            class="fill-muted-foreground font-mono text-[9px]"
          >
            {fmtBucketLabel(bucket.bucketStart, metrics.granularity)}
          </text>
        {/each}

        {#if metrics.buckets.length > 0}
          {@const netD = metrics.buckets
            .map((b, idx) => {
              const bx = bandX(idx, metrics.buckets.length)
              const net = b.counters.linesAdded - b.counters.linesDeleted
              const y = locZeroY - (net / locDomain) * (PH / 2)
              return `${idx === 0 ? 'M' : 'L'}${bx.cx},${y}`
            })
            .join(' ')}
          <path
            d={netD}
            fill="none"
            stroke="currentColor"
            class="text-foreground"
            stroke-opacity="0.65"
            stroke-width="1.25"
            stroke-dasharray="3 2"
          />
        {/if}
      </svg>
    </div>
  </div>
</div>

<!-- 3. Parent View: Efficiency Quadrant Scatter + Child Breakdown Table ---- -->
{#if hasMultipleChildren}
  <div class={metricsStyles.chartCard}>
    <div class={metricsStyles.chartHeader}>
      <div class="flex items-center gap-2">
        <span class={metricsStyles.chartTitle}>
          {childGroupLabel} Efficiency Quadrant
        </span>
        <span class="font-mono text-[10px] text-muted-foreground">
          Bubble size = LOC churn · red ring = defect &gt; 10% · click dot to drill down
        </span>
      </div>
      <div class={metricsStyles.segmented}>
        <button
          type="button"
          class={scatterPreset === 'spend_prs'
            ? metricsStyles.segmentedItemActive
            : metricsStyles.segmentedItem}
          onclick={() => (scatterPreset = 'spend_prs')}
        >
          Spend × PRs
        </button>
        <button
          type="button"
          class={scatterPreset === 'loc_defect'
            ? metricsStyles.segmentedItemActive
            : metricsStyles.segmentedItem}
          onclick={() => (scatterPreset = 'loc_defect')}
        >
          LOC × Defect %
        </button>
      </div>
    </div>

    <div class="p-2">
      <svg viewBox={`0 0 ${SW} ${SH}`} class="h-60 w-full">
        <!-- Subtle favorable / costly quadrant corner tints -->
        {#if scatterPreset === 'spend_prs'}
          <rect
            x={SM.l}
            y={SM.t}
            width={Math.max(0, scatterMedPx - SM.l)}
            height={Math.max(0, scatterMedPy - SM.t)}
            fill={SEMANTIC_COLORS.pos}
            fill-opacity="0.045"
          />
          <rect
            x={scatterMedPx}
            y={scatterMedPy}
            width={Math.max(0, SW - SM.r - scatterMedPx)}
            height={Math.max(0, SH - SM.b - scatterMedPy)}
            fill={SEMANTIC_COLORS.neg}
            fill-opacity="0.045"
          />
          <text
            x={SM.l + 6}
            y={SM.t + 12}
            class="fill-emerald-600/80 font-mono text-[9px] dark:fill-emerald-400/80"
          >
            High output · Low spend
          </text>
          <text
            x={SW - SM.r - 6}
            y={SH - SM.b - 6}
            text-anchor="end"
            class="fill-rose-600/80 font-mono text-[9px] dark:fill-rose-400/80"
          >
            Costly · Low output
          </text>
        {:else}
          <rect
            x={scatterMedPx}
            y={scatterMedPy}
            width={Math.max(0, SW - SM.r - scatterMedPx)}
            height={Math.max(0, SH - SM.b - scatterMedPy)}
            fill={SEMANTIC_COLORS.pos}
            fill-opacity="0.045"
          />
          <rect
            x={SM.l}
            y={SM.t}
            width={Math.max(0, scatterMedPx - SM.l)}
            height={Math.max(0, scatterMedPy - SM.t)}
            fill={SEMANTIC_COLORS.neg}
            fill-opacity="0.045"
          />
          <text
            x={SW - SM.r - 6}
            y={SH - SM.b - 6}
            text-anchor="end"
            class="fill-emerald-600/80 font-mono text-[9px] dark:fill-emerald-400/80"
          >
            High churn · Low defects
          </text>
          <text
            x={SM.l + 6}
            y={SM.t + 12}
            class="fill-rose-600/80 font-mono text-[9px] dark:fill-rose-400/80"
          >
            Elevated defect rate
          </text>
        {/if}

        <!-- Grid + axes -->
        {#each buildTicks(scatterYMax, 4) as tick (tick)}
          {@const y = scatterY(tick)}
          <line
            x1={SM.l}
            x2={SW - SM.r}
            y1={y}
            y2={y}
            stroke="currentColor"
            class="text-border"
            stroke-opacity="0.45"
          />
          <text
            x={SM.l - 6}
            y={y + 3}
            text-anchor="end"
            class="fill-muted-foreground font-mono text-[9px]"
          >
            {scatterPreset === 'spend_prs' ? Math.round(tick) : `${Math.round(tick)}%`}
          </text>
        {/each}

        {#each buildTicks(scatterXMax, 4) as tick (tick)}
          {@const x = scatterX(tick)}
          <line
            x1={x}
            x2={x}
            y1={SM.t}
            y2={SH - SM.b}
            stroke="currentColor"
            class="text-border"
            stroke-opacity="0.35"
          />
          <text
            x={x}
            y={SH - 10}
            text-anchor="middle"
            class="fill-muted-foreground font-mono text-[9px]"
          >
            {scatterPreset === 'spend_prs' ? fmtCurrency(tick) : fmtCompact(tick)}
          </text>
        {/each}

        <!-- Median crosshairs -->
        <line
          x1={scatterMedPx}
          x2={scatterMedPx}
          y1={SM.t}
          y2={SH - SM.b}
          stroke="currentColor"
          class="text-muted-foreground"
          stroke-dasharray="4 3"
          stroke-opacity="0.5"
        />
        <line
          x1={SM.l}
          x2={SW - SM.r}
          y1={scatterMedPy}
          y2={scatterMedPy}
          stroke="currentColor"
          class="text-muted-foreground"
          stroke-dasharray="4 3"
          stroke-opacity="0.5"
        />

        <!-- Bubbles -->
        {#each scatterItems as item (item.key)}
          {@const cx = scatterX(scatterPreset === 'spend_prs' ? item.costUsd : item.locChurn)}
          {@const cy = scatterY(
            scatterPreset === 'spend_prs' ? item.prsMerged : item.defectRate * 100,
          )}
          {@const r = bubbleR(item.locChurn)}
          {@const isActive = !hoveredSeries || hoveredSeries === item.key}
          <g
            class="cursor-pointer"
            opacity={isActive ? 1 : 0.2}
            role="button"
            tabindex="0"
            aria-label={`Inspect ${item.label}`}
            onmouseenter={() => (hoveredSeries = item.key)}
            onmouseleave={() => (hoveredSeries = null)}
            onclick={() => {
              const href = childHref(item)
              if (href) void goto(href)
            }}
            onkeydown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                const href = childHref(item)
                if (href) void goto(href)
              }
            }}
          >
            {#if item.defectRate > 0.1}
              <circle
                {cx}
                {cy}
                r={r + 3}
                fill="none"
                stroke={SEMANTIC_COLORS.neg}
                stroke-width="1.5"
                stroke-dasharray="2 2"
              />
            {/if}
            <circle
              {cx}
              {cy}
              {r}
              fill={item.color}
              fill-opacity="0.72"
              stroke={item.color}
              stroke-width="1.5"
            >
              <title>
                {item.label}: {item.runs} runs · {item.prsMerged} PRs · {fmtCurrency(item.costUsd)} · +{fmtInt(item.linesAdded)}/-{fmtInt(item.linesDeleted)} LOC · {(item.defectRate * 100).toFixed(1)}% defects
              </title>
            </circle>
            <text
              x={cx + r + 4}
              y={cy + 3}
              class="fill-foreground font-mono text-[10px] font-medium"
            >
              {item.label}
            </text>
          </g>
        {/each}
      </svg>
    </div>
  </div>

  <!-- Dense Sortable Breakdown Table -->
  <div class={metricsStyles.panel}>
    <div class={metricsStyles.panelHeader}>
      <span class={metricsStyles.panelTitle}>{childGroupLabel} Breakdown</span>
      <span class="font-mono text-[10px] text-muted-foreground">
        Hover row to highlight charts · click to drill down
      </span>
    </div>
    <div class={metricsStyles.tableWrap}>
      <table class={metricsStyles.table}>
        <thead>
          <tr>
            <th class={metricsStyles.th}>{childGroupLabel}</th>
            <th class={`${metricsStyles.thSortable} text-right`} onclick={() => toggleSort('runs')}>
              Flows {sortCol === 'runs' ? (sortDir === 'desc' ? '↓' : '↑') : ''}
            </th>
            <th class={`${metricsStyles.th} text-right`}>Success</th>
            <th class={`${metricsStyles.thSortable} text-right`} onclick={() => toggleSort('spend')}>
              Spend {sortCol === 'spend' ? (sortDir === 'desc' ? '↓' : '↑') : ''}
            </th>
            <th class={`${metricsStyles.th} text-right`}>$/PR</th>
            <th class={`${metricsStyles.thSortable} text-right`} onclick={() => toggleSort('saved')}>
              Saved {sortCol === 'saved' ? (sortDir === 'desc' ? '↓' : '↑') : ''}
            </th>
            <th class={`${metricsStyles.thSortable} text-right`} onclick={() => toggleSort('prs')}>
              PRs {sortCol === 'prs' ? (sortDir === 'desc' ? '↓' : '↑') : ''}
            </th>
            <th class={`${metricsStyles.thSortable} text-right`} onclick={() => toggleSort('defect')}>
              Defect % {sortCol === 'defect' ? (sortDir === 'desc' ? '↓' : '↑') : ''}
            </th>
            <th class={`${metricsStyles.thSortable} text-right`} onclick={() => toggleSort('loc')}>
              LOC diffstat {sortCol === 'loc' ? (sortDir === 'desc' ? '↓' : '↑') : ''}
            </th>
          </tr>
        </thead>
        <tbody>
          {#each sortedChildren as child (child.key)}
            {@const href = childHref(child)}
            {@const diff = computeDiffBlocks(child.linesAdded, child.linesDeleted, 5)}
            <tr
              class="transition-colors hover:bg-muted/40"
              style={`opacity: ${hoveredSeries && hoveredSeries !== child.key ? 0.4 : 1}`}
              onmouseenter={() => (hoveredSeries = child.key)}
              onmouseleave={() => (hoveredSeries = null)}
            >
              <td class={metricsStyles.td}>
                <div class="flex items-center gap-2">
                  <span
                    class="inline-block size-2 shrink-0 rounded-full"
                    style={`background: ${child.color}`}
                  ></span>
                  {#if href}
                    <a {href} class="font-medium underline-offset-2 hover:underline">
                      {child.label}
                    </a>
                  {:else}
                    <span class="text-muted-foreground">{child.label}</span>
                  {/if}
                </div>
              </td>
              <td class={`${metricsStyles.td} text-right`}>
                <div class="inline-flex items-center gap-2">
                  {#if child.sparkRuns.length > 1}
                    <svg width="42" height="14" aria-hidden="true">
                      <path
                        d={buildSparklinePath(child.sparkRuns, 42, 14)}
                        fill="none"
                        stroke={child.color}
                        stroke-width="1.25"
                      />
                    </svg>
                  {/if}
                  <span>{child.runs}</span>
                </div>
              </td>
              <td
                class={`${metricsStyles.td} text-right ${child.successRate >= 0.9 ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}
              >
                {(child.successRate * 100).toFixed(0)}%
              </td>
              <td class={`${metricsStyles.td} text-right`}>
                {child.costUsd > 0 ? fmtCurrency(child.costUsd) : '—'}
              </td>
              <td class={`${metricsStyles.tdMuted} text-right`}>
                {child.costPerPr !== null ? fmtCurrency(child.costPerPr) : '—'}
              </td>
              <td class={`${metricsStyles.td} text-right text-emerald-600 dark:text-emerald-400`}>
                {child.laborSavedHours}h
              </td>
              <td class={`${metricsStyles.td} text-right`}>{child.prsMerged}</td>
              <td
                class={`${metricsStyles.td} text-right ${child.defectRate > 0.1 ? 'text-rose-600 dark:text-rose-400' : child.defectRate > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-muted-foreground'}`}
              >
                {child.prsMerged > 0 ? `${(child.defectRate * 100).toFixed(1)}%` : '—'}
              </td>
              <td class={`${metricsStyles.td} text-right`}>
                {#if child.locChurn > 0}
                  <div class="inline-flex items-center gap-1.5">
                    <span class={metricsStyles.diffAdd}>+{fmtCompact(child.linesAdded)}</span>
                    <span class={metricsStyles.diffDel}>-{fmtCompact(child.linesDeleted)}</span>
                    <span class={metricsStyles.diffBlocks} aria-hidden="true">
                      {#each Array(diff.green) as _, i (`dg-${i}`)}
                        <span class={metricsStyles.diffBlockAdd}></span>
                      {/each}
                      {#each Array(diff.red) as _, i (`dr-${i}`)}
                        <span class={metricsStyles.diffBlockDel}></span>
                      {/each}
                    </span>
                  </div>
                {:else}
                  <span class="text-muted-foreground">—</span>
                {/if}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  </div>
{/if}
