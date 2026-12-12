<script lang="ts">
  import { replaceState } from '$app/navigation'
  import { Badge } from '@cloudvoyant/helical-svelte'
  import { X } from 'lucide-svelte'
  import type { MetricsApiPayload } from '$lib/server/metrics/service.js'
  import {
    buildFlowYieldSummaries,
    buildStepDropoffSeries,
    computeDiffBlocks,
    enrichFlowRuns,
    fmtCompact,
    fmtCurrency,
    fmtInt,
    formatDurationMs,
    niceMax,
    quantile,
    SEMANTIC_COLORS,
    shortModelName,
    type EnrichedFlowRun,
    type RunOutcomeKind,
  } from './charts.js'
  import ModelSpendPanel from './ModelSpendPanel.svelte'
  import RunDetailDrawer from './RunDetailDrawer.svelte'
  import { metricsStyles } from './styles.js'

  type Props = {
    metrics: MetricsApiPayload
    owner: string
    fromDate: string
    toDate: string
    initialRunId?: string | null
    embedded?: boolean
  }

  let {
    metrics,
    owner,
    fromDate,
    toDate,
    initialRunId = null,
    embedded = false,
  }: Props = $props()

  // Interactive filter & view state
  let flowFilter = $state<string | null>(null)
  let outcomeFilter = $state<RunOutcomeKind | null>(null)
  let stepFilter = $state<{ flowName: string; step: number } | null>(null)
  let yieldSort = $state<'volume' | 'clean'>('volume')
  let stripMetric = $state<'cost' | 'duration' | 'tokens' | 'netLoc'>('cost')
  let brushRange = $state<{ min: number; max: number } | null>(null)
  let selectedRunId = $state<string | null>(null)

  $effect(() => {
    if (initialRunId) {
      selectedRunId = initialRunId
    }
  })

  // Hover readouts
  let hoveredYield = $state<{
    flowName: string
    label: string
    count: number
    pct: number
    spendUsd: number
  } | null>(null)
  let hoveredRun = $state<EnrichedFlowRun | null>(null)
  let hoveredStep = $state<{
    flowName: string
    step: number
    reached: number
    pct: number
    droppedHere: number
    burnedUsd: number
  } | null>(null)

  // Brush drag state
  let brushStartX = $state<number | null>(null)
  let brushCurX = $state<number | null>(null)

  const enrichedRuns = $derived(enrichFlowRuns(metrics.recentRuns))

  const selectedRun = $derived(
    selectedRunId ? (enrichedRuns.find((r) => r.id === selectedRunId) ?? null) : null,
  )

  const sortedFlows = $derived(
    [...metrics.byFlow].sort((a, b) => b.counters.runs - a.counters.runs),
  )

  // Chart A: Outcome Yield Summaries
  const yieldRows = $derived.by(() => {
    const base = buildFlowYieldSummaries(enrichedRuns)
    if (yieldSort === 'clean') {
      return [...base].sort((a, b) => b.cleanRate - a.cleanRate || b.total - a.total)
    }
    return base
  })

  // Chart B: Strip Plot geometry & scaling
  const SW = 820
  const ROW_H = 34
  const SM = { t: 10, r: 18, b: 26, l: 106 }
  const SPW = SW - SM.l - SM.r
  const stripFlowOrder = $derived(yieldRows.map((y) => y.flowName))
  const stripHeight = $derived(Math.max(90, SM.t + SM.b + stripFlowOrder.length * ROW_H))

  function metricValue(run: EnrichedFlowRun): number {
    if (stripMetric === 'cost') return run.costUsd
    if (stripMetric === 'duration') return run.durationMs / 60_000 // minutes
    if (stripMetric === 'tokens') return run.tokens
    return run.netLoc
  }

  function formatMetricValue(val: number): string {
    if (stripMetric === 'cost') return fmtCurrency(val)
    if (stripMetric === 'duration') return formatDurationMs(val * 60_000)
    if (stripMetric === 'tokens') return fmtCompact(val)
    return `${val >= 0 ? '+' : ''}${fmtCompact(val)}`
  }

  const stripDomain = $derived.by(() => {
    const vals = enrichedRuns.map((r) => metricValue(r))
    if (stripMetric === 'netLoc') {
      const minV = Math.min(0, ...vals)
      const maxV = Math.max(100, ...vals)
      const span = Math.max(Math.abs(minV), Math.abs(maxV))
      const nice = niceMax(span)
      return { min: minV < 0 ? -nice : 0, max: nice, isLog: false }
    }
    const maxV = Math.max(1, ...vals)
    return { min: 0, max: niceMax(maxV), isLog: true }
  })

  function stripX(val: number): number {
    if (stripDomain.isLog) {
      const norm = Math.log1p(Math.max(0, val)) / Math.max(1e-6, Math.log1p(stripDomain.max))
      return SM.l + Math.max(0, Math.min(1, norm)) * SPW
    }
    const span = Math.max(1e-6, stripDomain.max - stripDomain.min)
    const norm = (val - stripDomain.min) / span
    return SM.l + Math.max(0, Math.min(1, norm)) * SPW
  }

  function invertStripX(px: number): number {
    const t = Math.max(0, Math.min(1, (px - SM.l) / SPW))
    if (stripDomain.isLog) {
      return Math.expm1(t * Math.log1p(stripDomain.max))
    }
    return stripDomain.min + t * (stripDomain.max - stripDomain.min)
  }

  const stripTicks = $derived.by(() => {
    if (!stripDomain.isLog) {
      const ticks = [stripDomain.min, 0, stripDomain.max / 2, stripDomain.max]
      return [...new Set(ticks)].sort((a, b) => a - b)
    }
    const steps = [0, 0.25, 0.5, 0.75, 1]
    return steps.map((t) => Math.expm1(t * Math.log1p(stripDomain.max)))
  })

  function deterministicJitter(id: string): number {
    let h = 2166136261
    for (let i = 0; i < id.length; i += 1) {
      h ^= id.charCodeAt(i)
      h = Math.imul(h, 16777619)
    }
    return ((Math.abs(h) % 1000) / 1000 - 0.5) * 16
  }

  const stripRowStats = $derived.by(() => {
    const stats = new Map<
      string,
      { runs: EnrichedFlowRun[]; p25: number; p50: number; p75: number; p90: number }
    >()
    for (const flowName of stripFlowOrder) {
      const list = enrichedRuns.filter((r) => r.flowName === flowName)
      const vals = list.map((r) => metricValue(r))
      stats.set(flowName, {
        runs: list,
        p25: quantile(vals, 0.25),
        p50: quantile(vals, 0.5),
        p75: quantile(vals, 0.75),
        p90: quantile(vals, 0.9),
      })
    }
    return stats
  })

  // Chart C: Step Drop-off Curve
  const CW = 420
  const CH = 186
  const CM = { t: 12, r: 16, b: 26, l: 38 }
  const CPW = CW - CM.l - CM.r
  const CPH = CH - CM.t - CM.b

  const dropoff = $derived(buildStepDropoffSeries(enrichedRuns, flowFilter))

  function stepX(step: number, maxSteps: number): number {
    if (maxSteps <= 1) return CM.l + CPW / 2
    return CM.l + ((step - 1) / (maxSteps - 1)) * CPW
  }

  function stepY(pct: number): number {
    return CM.t + CPH - (Math.max(0, Math.min(100, pct)) / 100) * CPH
  }

  function buildStepPath(points: ReadonlyArray<{ step: number; pct: number }>, maxSteps: number): string {
    if (points.length === 0) return ''
    return points
      .map((pt, idx) => {
        const x = stepX(pt.step, maxSteps)
        const y = stepY(pt.pct)
        if (idx === 0) return `M${x.toFixed(1)},${y.toFixed(1)}`
        const prevY = stepY(points[idx - 1]!.pct)
        return `H${x.toFixed(1)} V${y.toFixed(1)}`.replace(/^/, `M${stepX(points[idx - 1]!.step, maxSteps).toFixed(1)},${prevY.toFixed(1)} `).replace(/^M[^ ]+ /, '')
      })
      .join(' ')
  }

  // Runs matching active interactive filters (shown in compact inspector when user drills down)
  const hasDrilldownFilter = $derived(
    Boolean(flowFilter || outcomeFilter || stepFilter || brushRange),
  )

  const matchedRuns = $derived.by(() => {
    return enrichedRuns
      .filter((r) => {
        if (flowFilter && r.flowName !== flowFilter) return false
        if (outcomeFilter && r.outcome !== outcomeFilter) return false
        if (stepFilter) {
          if (r.flowName !== stepFilter.flowName) return false
          const comp = r.stepsCompleted ?? 0
          if (comp !== stepFilter.step - 1) return false
        }
        if (brushRange) {
          const v = metricValue(r)
          if (v < brushRange.min || v > brushRange.max) return false
        }
        return true
      })
      .sort((a, b) => b.costUsd - a.costUsd || b.startedAt.localeCompare(a.startedAt))
  })

  const modelScopeRuns = $derived(
    flowFilter ? enrichedRuns.filter((r) => r.flowName === flowFilter) : enrichedRuns,
  )

  function openRunDrawer(id: string) {
    selectedRunId = id
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href)
      url.searchParams.set('tab', 'analytics')
      url.searchParams.set('slice', 'flow')
      url.searchParams.set('run', id)
      replaceState(url, {})
    }
  }

  function closeRunDrawer() {
    selectedRunId = null
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href)
      url.searchParams.delete('run')
      replaceState(url, {})
    }
  }

  function clearFilters() {
    flowFilter = null
    outcomeFilter = null
    stepFilter = null
    brushRange = null
  }

  function toggleSegment(flowName: string, outcome: RunOutcomeKind) {
    if (flowFilter === flowName && outcomeFilter === outcome) {
      outcomeFilter = null
    } else {
      flowFilter = flowName
      outcomeFilter = outcome
    }
  }

  function clientToSvgX(event: PointerEvent, svgEl: SVGSVGElement): number {
    const rect = svgEl.getBoundingClientRect()
    if (rect.width <= 0) return SM.l
    return ((event.clientX - rect.left) / rect.width) * SW
  }

  function handleBrushDown(event: PointerEvent) {
    const target = event.target as Element | null
    if (target?.closest('[data-run-dot]')) return
    const svg = event.currentTarget as SVGSVGElement
    const x = Math.max(SM.l, Math.min(SW - SM.r, clientToSvgX(event, svg)))
    brushStartX = x
    brushCurX = x
  }

  function handleBrushMove(event: PointerEvent) {
    if (brushStartX === null) return
    const svg = event.currentTarget as SVGSVGElement
    brushCurX = Math.max(SM.l, Math.min(SW - SM.r, clientToSvgX(event, svg)))
  }

  function handleBrushUp() {
    if (brushStartX !== null && brushCurX !== null) {
      const lo = Math.min(brushStartX, brushCurX)
      const hi = Math.max(brushStartX, brushCurX)
      if (hi - lo > 8) {
        brushRange = { min: invertStripX(lo), max: invertStripX(hi) }
      }
    }
    brushStartX = null
    brushCurX = null
  }

  function outcomeName(outcome: RunOutcomeKind): string {
    if (outcome === 'clean') return 'Merged clean'
    if (outcome === 'defect') return 'Merged w/ defect'
    if (outcome === 'no_pr') return 'Completed, no PR'
    return 'Failed'
  }
</script>

<!-- 1. Dynamic Per-Flow Summary Cards (click to focus flow across all charts) -->
<div class={metricsStyles.funnelGrid}>
  {#each sortedFlows as flow (flow.flowName)}
    {@const c = flow.counters}
    {@const successRate = c.runs > 0 ? (c.succeeded / c.runs) * 100 : 0}
    {@const spendUsd = c.costUsdMicros / 1_000_000}
    {@const avgSpend = c.runs > 0 && spendUsd > 0 ? spendUsd / c.runs : null}
    {@const avgDur = c.runs > 0 ? c.durationMs / c.runs : 0}
    {@const diff = computeDiffBlocks(c.linesAdded, c.linesDeleted, 5)}
    {@const isSelected = flowFilter === flow.flowName}
    <button
      type="button"
      class={`${metricsStyles.panel} cursor-pointer text-left transition-colors hover:border-foreground/40 ${isSelected ? 'ring-1 ring-primary' : flowFilter ? 'opacity-55' : ''}`}
      onclick={() => (flowFilter = isSelected ? null : flow.flowName)}
    >
      <div class={metricsStyles.panelHeader}>
        <div class="flex items-center gap-2">
          <span class={metricsStyles.panelTitle}>{flow.flowName}</span>
          <span class="font-mono text-[10px] text-muted-foreground">{c.runs} runs</span>
        </div>
        <Badge variant="outline">
          <span
            class={successRate >= 90
              ? 'text-emerald-600 dark:text-emerald-400'
              : 'text-amber-600 dark:text-amber-400'}
          >
            {successRate.toFixed(0)}% ok
          </span>
        </Badge>
      </div>
      <div class={`${metricsStyles.panelBody} flex flex-col gap-1.5 font-mono text-[11px]`}>
        <div class="flex justify-between">
          <span class="text-muted-foreground">PRs merged</span>
          <span class="text-violet-600 dark:text-violet-400">{c.prsMerged}</span>
        </div>
        <div class="flex justify-between">
          <span class="text-muted-foreground">LOC delta</span>
          {#if c.linesAdded + c.linesDeleted > 0}
            <span class="inline-flex items-center gap-1.5">
              <span class={metricsStyles.diffAdd}>+{fmtCompact(c.linesAdded)}</span>
              <span class={metricsStyles.diffDel}>-{fmtCompact(c.linesDeleted)}</span>
              <span class={metricsStyles.diffBlocks} aria-hidden="true">
                {#each Array(diff.green) as _, i (`fg-${i}`)}
                  <span class={metricsStyles.diffBlockAdd}></span>
                {/each}
                {#each Array(diff.red) as _, i (`fr-${i}`)}
                  <span class={metricsStyles.diffBlockDel}></span>
                {/each}
              </span>
            </span>
          {:else}
            <span class="text-muted-foreground">—</span>
          {/if}
        </div>
        <div class="flex justify-between">
          <span class="text-muted-foreground">Spend (avg/run)</span>
          <span>
            {spendUsd > 0 ? `${fmtCurrency(spendUsd)} (${fmtCurrency(avgSpend ?? 0)})` : '—'}
          </span>
        </div>
        <div class="flex justify-between">
          <span class="text-muted-foreground">Avg duration · Defects</span>
          <span>
            {formatDurationMs(avgDur)} ·
            <span
              class={c.defectsCaused > 0
                ? 'text-rose-600 dark:text-rose-400'
                : 'text-muted-foreground'}
            >
              {c.defectsCaused}
            </span>
          </span>
        </div>
      </div>
    </button>
  {/each}
</div>

<!-- 2. Chart A: Outcome Yield Bars (full width) ---------------------------- -->
{#if yieldRows.length > 0}
  <div class={metricsStyles.chartCard}>
    <div class={metricsStyles.chartHeader}>
      <div class="flex items-center gap-2">
        <span class={metricsStyles.chartTitle}>Outcome Yield by Flow</span>
        <span class={metricsStyles.chartSub}>
          {#if hoveredYield}
            {hoveredYield.flowName} · {hoveredYield.label}: {hoveredYield.count} ({hoveredYield.pct.toFixed(0)}%) · {fmtCurrency(hoveredYield.spendUsd)}
          {:else}
            Click any segment to inspect matching runs
          {/if}
        </span>
      </div>
      <div class="flex items-center gap-2">
        <div class="hidden items-center gap-2 font-mono text-[10px] text-muted-foreground md:flex">
          <span class="inline-flex items-center gap-1">
            <span class="size-2 rounded-xs bg-emerald-500"></span> Clean merge
          </span>
          <span class="inline-flex items-center gap-1">
            <span class="size-2 rounded-xs bg-amber-500"></span> w/ defect
          </span>
          <span class="inline-flex items-center gap-1">
            <span class="size-2 rounded-xs bg-zinc-500"></span> No PR
          </span>
          <span class="inline-flex items-center gap-1">
            <span class="size-2 rounded-xs bg-rose-500"></span> Failed
          </span>
        </div>
        <div class={metricsStyles.segmented}>
          <button
            type="button"
            class={yieldSort === 'volume'
              ? metricsStyles.segmentedItemActive
              : metricsStyles.segmentedItem}
            onclick={() => (yieldSort = 'volume')}
          >
            Volume
          </button>
          <button
            type="button"
            class={yieldSort === 'clean'
              ? metricsStyles.segmentedItemActive
              : metricsStyles.segmentedItem}
            onclick={() => (yieldSort = 'clean')}
          >
            Clean %
          </button>
        </div>
      </div>
    </div>

    <div class="flex flex-col gap-1.5 px-3 pb-3 pt-1">
      {#each yieldRows as row (row.flowName)}
        {@const dimmed = flowFilter !== null && flowFilter !== row.flowName}
        {@const segments = [
          {
            kind: 'clean' as RunOutcomeKind,
            label: 'Merged clean',
            count: row.clean,
            spendUsd: row.spendCleanUsd,
            color: SEMANTIC_COLORS.pos,
          },
          {
            kind: 'defect' as RunOutcomeKind,
            label: 'Merged w/ defect',
            count: row.defect,
            spendUsd: row.spendDefectUsd,
            color: SEMANTIC_COLORS.warn,
          },
          {
            kind: 'no_pr' as RunOutcomeKind,
            label: 'Completed, no PR',
            count: row.noPr,
            spendUsd: row.spendNoPrUsd,
            color: SEMANTIC_COLORS.muted,
          },
          {
            kind: 'failed' as RunOutcomeKind,
            label: 'Failed',
            count: row.failed,
            spendUsd: row.spendFailedUsd,
            color: SEMANTIC_COLORS.neg,
          },
        ]}
        <div
          class="grid grid-cols-[100px_1fr_220px] items-center gap-2.5 font-mono text-[11px] transition-opacity"
          style={`opacity: ${dimmed ? 0.35 : 1}`}
        >
          <button
            type="button"
            class="cursor-pointer truncate text-left font-medium text-foreground hover:underline"
            onclick={() => (flowFilter = flowFilter === row.flowName ? null : row.flowName)}
          >
            {row.flowName}
          </button>

          <div class="flex h-4 w-full overflow-hidden rounded-xs bg-muted/40">
            {#each segments as seg (seg.kind)}
              {#if seg.count > 0}
                {@const pct = (seg.count / row.total) * 100}
                {@const isActiveSeg = flowFilter === row.flowName && outcomeFilter === seg.kind}
                <button
                  type="button"
                  class={`h-full cursor-pointer transition-opacity hover:opacity-100 ${isActiveSeg ? 'ring-1 ring-inset ring-foreground' : 'opacity-88'}`}
                  style={`width: ${pct}%; background: ${seg.color}`}
                  aria-label={`${row.flowName} ${seg.label}: ${seg.count}`}
                  onmouseenter={() =>
                    (hoveredYield = {
                      flowName: row.flowName,
                      label: seg.label,
                      count: seg.count,
                      pct,
                      spendUsd: seg.spendUsd,
                    })}
                  onmouseleave={() => (hoveredYield = null)}
                  onclick={() => toggleSegment(row.flowName, seg.kind)}
                ></button>
              {/if}
            {/each}
          </div>

          <div class="truncate text-right text-[10px] text-muted-foreground tabular-nums">
            <span class="text-foreground">n={row.total}</span>
            · $/clean
            <span class="text-sky-600 dark:text-sky-400">
              {row.costPerCleanMerge !== null ? fmtCurrency(row.costPerCleanMerge) : '—'}
            </span>
            · p50 {formatDurationMs(row.p50DurationMs)}
          </div>
        </div>
      {/each}
    </div>
  </div>
{/if}

<!-- 3. Chart B: Run Distribution Strip Plot (full width, outliers + brush) -- -->
{#if yieldRows.length > 0}
  <div class={metricsStyles.chartCard}>
    <div class={metricsStyles.chartHeader}>
      <div class="flex min-w-0 items-center gap-2">
        <span class={metricsStyles.chartTitle}>Run Distribution (Outliers)</span>
        <span class={`${metricsStyles.chartSub} truncate`}>
          {#if hoveredRun}
            {hoveredRun.flowName} · {hoveredRun.issueRef ?? (hoveredRun.prNumber ? `#${hoveredRun.prNumber}` : hoveredRun.workspaceKey)} · {formatMetricValue(metricValue(hoveredRun))} · {hoveredRun.models[0] ? shortModelName(hoveredRun.models[0]) : hoveredRun.status}
          {:else}
            Drag across plot to brush range · click dot to inspect · hollow = no PR · red ring = defect
          {/if}
        </span>
      </div>
      <div class={metricsStyles.segmented}>
        {#each [{ id: 'cost', label: 'Cost ($)' }, { id: 'duration', label: 'Duration' }, { id: 'tokens', label: 'Tokens' }, { id: 'netLoc', label: 'Net LOC' }] as const as m (m.id)}
          <button
            type="button"
            class={stripMetric === m.id
              ? metricsStyles.segmentedItemActive
              : metricsStyles.segmentedItem}
            onclick={() => {
              stripMetric = m.id
              brushRange = null
            }}
          >
            {m.label}
          </button>
        {/each}
      </div>
    </div>

    <div class={metricsStyles.chartBody}>
      <svg
        viewBox={`0 0 ${SW} ${stripHeight}`}
        class="w-full select-none"
        style={`height: ${Math.max(120, Math.min(300, stripHeight))}px`}
        role="img"
        aria-label="Run distribution strip plot"
        onpointerdown={handleBrushDown}
        onpointermove={handleBrushMove}
        onpointerup={handleBrushUp}
        onpointerleave={handleBrushUp}
      >
        <!-- Vertical gridlines & X axis ticks -->
        {#each stripTicks as tick (tick)}
          {@const x = stripX(tick)}
          <line
            x1={x}
            x2={x}
            y1={SM.t}
            y2={stripHeight - SM.b}
            stroke="currentColor"
            class="text-border"
            stroke-opacity="0.55"
            shape-rendering="crispEdges"
          />
          <text
            x={x}
            y={stripHeight - 7}
            text-anchor="middle"
            class="fill-muted-foreground font-mono text-[9px]"
          >
            {formatMetricValue(tick)}
          </text>
        {/each}

        <!-- Active or dragging brush highlight -->
        {#if brushStartX !== null && brushCurX !== null}
          <rect
            x={Math.min(brushStartX, brushCurX)}
            y={SM.t}
            width={Math.abs(brushCurX - brushStartX)}
            height={stripHeight - SM.t - SM.b}
            fill={SEMANTIC_COLORS.sky}
            fill-opacity="0.16"
            stroke={SEMANTIC_COLORS.sky}
            stroke-width="1"
          />
        {:else if brushRange}
          {@const bx0 = stripX(brushRange.min)}
          {@const bx1 = stripX(brushRange.max)}
          <rect
            x={Math.min(bx0, bx1)}
            y={SM.t}
            width={Math.max(2, Math.abs(bx1 - bx0))}
            height={stripHeight - SM.t - SM.b}
            fill={SEMANTIC_COLORS.sky}
            fill-opacity="0.12"
            stroke={SEMANTIC_COLORS.sky}
            stroke-width="1"
            stroke-dasharray="3 2"
          />
        {/if}

        <!-- Flow lanes -->
        {#each stripFlowOrder as flowName, rowIdx (flowName)}
          {@const cy = SM.t + rowIdx * ROW_H + ROW_H / 2}
          {@const stat = stripRowStats.get(flowName)}
          {@const dimmed = flowFilter !== null && flowFilter !== flowName}

          <g opacity={dimmed ? 0.25 : 1}>
            <!-- Subtle lane guide -->
            <line
              x1={SM.l}
              x2={SW - SM.r}
              y1={cy}
              y2={cy}
              stroke="currentColor"
              class="text-border"
              stroke-opacity="0.4"
            />
            <text
              x={SM.l - 8}
              y={cy + 3}
              text-anchor="end"
              class="fill-foreground font-mono text-[10px]"
            >
              {flowName}
            </text>

            {#if stat && stat.runs.length > 0}
              <!-- Faint IQR band (p25..p75) -->
              {@const x25 = stripX(stat.p25)}
              {@const x75 = stripX(stat.p75)}
              {@const x50 = stripX(stat.p50)}
              {@const x90 = stripX(stat.p90)}
              <rect
                x={Math.min(x25, x75)}
                y={cy - 8}
                width={Math.max(2, Math.abs(x75 - x25))}
                height="16"
                rx="2"
                fill="currentColor"
                class="text-muted-foreground"
                fill-opacity="0.12"
              />
              <!-- p50 tick -->
              <line
                x1={x50}
                x2={x50}
                y1={cy - 11}
                y2={cy + 11}
                stroke="currentColor"
                class="text-foreground"
                stroke-width="1.5"
                stroke-opacity="0.7"
              />
              <!-- p90 dashed tick -->
              <line
                x1={x90}
                x2={x90}
                y1={cy - 10}
                y2={cy + 10}
                stroke={SEMANTIC_COLORS.warn}
                stroke-width="1.25"
                stroke-dasharray="2 2"
                stroke-opacity="0.8"
              />

              <!-- Run dots -->
              {#each stat.runs as run (run.id)}
                {@const cx = stripX(metricValue(run))}
                {@const dy = deterministicJitter(run.id)}
                {@const dotColor =
                  run.status === 'failed' || run.status === 'cancelled'
                    ? SEMANTIC_COLORS.neg
                    : run.status === 'succeeded'
                      ? SEMANTIC_COLORS.pos
                      : SEMANTIC_COLORS.muted}
                {@const inBrush =
                  !brushRange ||
                  (metricValue(run) >= brushRange.min && metricValue(run) <= brushRange.max)}
                <g
                  data-run-dot="true"
                  class="cursor-pointer"
                  opacity={inBrush ? 0.92 : 0.2}
                  role="button"
                  tabindex="0"
                  aria-label={`Inspect ${run.flowName} run ${run.id}`}
                  onmouseenter={() => (hoveredRun = run)}
                  onmouseleave={() => (hoveredRun = null)}
                  onclick={() => openRunDrawer(run.id)}
                  onkeydown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') openRunDrawer(run.id)
                  }}
                >
                  {#if run.defectsCaused > 0}
                    <circle
                      {cx}
                      cy={cy + dy}
                      r="6.2"
                      fill="none"
                      stroke={SEMANTIC_COLORS.neg}
                      stroke-width="1.4"
                    />
                  {/if}
                  <circle
                    {cx}
                    cy={cy + dy}
                    r="3.8"
                    fill={run.prMerged ? dotColor : 'transparent'}
                    stroke={dotColor}
                    stroke-width="1.5"
                  >
                    <title>
                      {run.flowName} · {run.issueRef ?? run.workspaceKey} · {formatMetricValue(metricValue(run))} · {run.status}
                    </title>
                  </circle>
                </g>
              {/each}
            {/if}
          </g>
        {/each}
      </svg>
    </div>
  </div>
{/if}

<!-- 4. Chart C (Step Drop-off Curve) + optional Model Usage & Spend -------- -->
<div class={embedded ? 'grid grid-cols-1 gap-5' : 'grid grid-cols-1 gap-5 lg:grid-cols-2'}>
  <div class={metricsStyles.chartCard}>
    <div class={metricsStyles.chartHeader}>
      <span class={metricsStyles.chartTitle}>
        Step Drop-off Curve
        {#if flowFilter}
          <span class="font-normal text-muted-foreground">· {flowFilter}</span>
        {/if}
      </span>
      <span class={metricsStyles.chartSub}>
        {#if hoveredStep}
          {hoveredStep.flowName} S{hoveredStep.step}: {hoveredStep.pct.toFixed(0)}% reached · {hoveredStep.droppedHere} dropped ({fmtCurrency(hoveredStep.burnedUsd)})
        {:else}
          % runs completing step 1..N · click step to filter
        {/if}
      </span>
    </div>

    <div class={metricsStyles.chartBody}>
      {#if dropoff.series.length > 0}
        <svg viewBox={`0 0 ${CW} ${CH}`} class="h-44 w-full">
          {#each [0, 25, 50, 75, 100] as pct (pct)}
            {@const y = stepY(pct)}
            <line
              x1={CM.l}
              x2={CW - CM.r}
              y1={y}
              y2={y}
              stroke="currentColor"
              class="text-border"
              stroke-opacity="0.55"
              shape-rendering="crispEdges"
            />
            <text
              x={CM.l - 5}
              y={y + 3}
              text-anchor="end"
              class="fill-muted-foreground font-mono text-[9px]"
            >
              {pct}%
            </text>
          {/each}

          {#each Array(dropoff.maxSteps) as _, idx (`sx-${idx}`)}
            {@const s = idx + 1}
            <text
              x={stepX(s, dropoff.maxSteps)}
              y={CH - 6}
              text-anchor="middle"
              class="fill-muted-foreground font-mono text-[9px]"
            >
              S{s}
            </text>
          {/each}

          {#each dropoff.series as s (s.flowName)}
            <path
              d={buildStepPath(s.points, dropoff.maxSteps)}
              fill="none"
              stroke={s.color}
              stroke-width="2"
              opacity="0.9"
            />
            {#each s.points as pt (pt.step)}
              {@const cx = stepX(pt.step, dropoff.maxSteps)}
              {@const cy = stepY(pt.pct)}
              {@const isActiveStep =
                stepFilter?.flowName === s.flowName && stepFilter?.step === pt.step}
              <circle
                {cx}
                {cy}
                r={isActiveStep ? 5 : pt.droppedHere > 0 ? 3.8 : 2.8}
                fill={pt.droppedHere > 0 ? SEMANTIC_COLORS.neg : s.color}
                stroke="currentColor"
                class="cursor-pointer text-card"
                stroke-width="1"
                role="button"
                tabindex="0"
                aria-label={`${s.flowName} step ${pt.step}`}
                onmouseenter={() =>
                  (hoveredStep = {
                    flowName: s.flowName,
                    step: pt.step,
                    reached: pt.reached,
                    pct: pt.pct,
                    droppedHere: pt.droppedHere,
                    burnedUsd: pt.burnedUsd,
                  })}
                onmouseleave={() => (hoveredStep = null)}
                onclick={() => {
                  stepFilter = isActiveStep ? null : { flowName: s.flowName, step: pt.step }
                }}
                onkeydown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    stepFilter = isActiveStep ? null : { flowName: s.flowName, step: pt.step }
                  }
                }}
              />
            {/each}
          {/each}
        </svg>

        <div class={metricsStyles.legendRow}>
          {#each dropoff.series as s (s.flowName)}
            <button
              type="button"
              class={metricsStyles.legendChip}
              onclick={() => (flowFilter = flowFilter === s.flowName ? null : s.flowName)}
            >
              <span class="size-2 rounded-full" style={`background: ${s.color}`}></span>
              <span class="text-foreground">{s.flowName}</span>
              <span>(n={s.runCount})</span>
            </button>
          {/each}
        </div>
      {:else}
        <div class="flex h-44 items-center justify-center font-mono text-[11px] text-muted-foreground">
          No step checklist telemetry recorded in this range.
        </div>
      {/if}
    </div>
  </div>

  {#if !embedded}
    <ModelSpendPanel
      runs={modelScopeRuns}
      sliceBy="flow"
      onSelectSlice={(fn) => (flowFilter = flowFilter === fn ? null : fn)}
    />
  {/if}
</div>

<!-- 5. Active Filter Drilldown Inspector (shown when segment/step/brush clicked) -->
{#if hasDrilldownFilter}
  <div class={metricsStyles.panel}>
    <div class={metricsStyles.panelHeader}>
      <div class="flex flex-wrap items-center gap-1.5">
        <span class={metricsStyles.panelTitle}>
          Filtered Runs ({matchedRuns.length})
        </span>
        {#if flowFilter}
          <span class={metricsStyles.filterChip}>
            flow: {flowFilter}
            <button type="button" class="cursor-pointer" onclick={() => (flowFilter = null)}>
              <X class="size-2.5" />
            </button>
          </span>
        {/if}
        {#if outcomeFilter}
          <span class={metricsStyles.filterChip}>
            outcome: {outcomeName(outcomeFilter)}
            <button type="button" class="cursor-pointer" onclick={() => (outcomeFilter = null)}>
              <X class="size-2.5" />
            </button>
          </span>
        {/if}
        {#if stepFilter}
          <span class={metricsStyles.filterChip}>
            dropped @ {stepFilter.flowName} S{stepFilter.step}
            <button type="button" class="cursor-pointer" onclick={() => (stepFilter = null)}>
              <X class="size-2.5" />
            </button>
          </span>
        {/if}
        {#if brushRange}
          <span class={metricsStyles.filterChip}>
            {stripMetric}: {formatMetricValue(brushRange.min)}–{formatMetricValue(brushRange.max)}
            <button type="button" class="cursor-pointer" onclick={() => (brushRange = null)}>
              <X class="size-2.5" />
            </button>
          </span>
        {/if}
      </div>
      <button
        type="button"
        class="cursor-pointer font-mono text-[10px] text-muted-foreground hover:text-foreground hover:underline"
        onclick={clearFilters}
      >
        Clear all
      </button>
    </div>

    <div class={metricsStyles.tableWrap}>
      <table class={metricsStyles.table}>
        <thead>
          <tr>
            <th class={metricsStyles.th}>Flow</th>
            <th class={metricsStyles.th}>Ref / Branch</th>
            <th class={metricsStyles.th}>Workspace</th>
            <th class={`${metricsStyles.th} text-right`}>Steps</th>
            <th class={`${metricsStyles.th} text-right`}>Spend</th>
            <th class={`${metricsStyles.th} text-right`}>Duration</th>
            <th class={metricsStyles.th}>Status</th>
          </tr>
        </thead>
        <tbody>
          {#each matchedRuns.slice(0, 25) as run (run.id)}
            <tr
              class="cursor-pointer transition-colors hover:bg-muted/35"
              onclick={() => openRunDrawer(run.id)}
            >
              <td class={metricsStyles.td}>{run.flowName}</td>
              <td class={`${metricsStyles.td} max-w-[260px] truncate`}>
                {run.issueRef ?? (run.prTitle ? `#${run.prNumber} ${run.prTitle}` : run.branchName ?? run.repoLabel)}
              </td>
              <td class={metricsStyles.tdMuted}>{run.workspaceKey}</td>
              <td class={`${metricsStyles.tdMuted} text-right`}>
                {run.stepsTotal ? `${run.stepsCompleted ?? 0}/${run.stepsTotal}` : '—'}
              </td>
              <td class={`${metricsStyles.td} text-right text-sky-600 dark:text-sky-400`}>
                {run.costUsd > 0 ? fmtCurrency(run.costUsd) : '—'}
              </td>
              <td class={`${metricsStyles.tdMuted} text-right`}>{formatDurationMs(run.durationMs)}</td>
              <td
                class={`${metricsStyles.td} ${run.status === 'succeeded' ? 'text-emerald-600 dark:text-emerald-400' : run.status === 'failed' ? 'text-rose-600 dark:text-rose-400' : 'text-muted-foreground'}`}
              >
                {run.status}
              </td>
            </tr>
          {:else}
            <tr>
              <td colspan="7" class={`${metricsStyles.tdMuted} text-center`}>
                No runs match the active filters.
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  </div>
{/if}

<RunDetailDrawer
  run={selectedRun}
  {owner}
  {fromDate}
  {toDate}
  granularity={metrics.granularity}
  onClose={closeRunDrawer}
/>
