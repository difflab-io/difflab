<script lang="ts">
  import { replaceState } from '$app/navigation'
  import {
    AlertTriangle,
    CheckCircle2,
    Download,
    ExternalLink,
    Search,
    X,
    XCircle,
  } from 'lucide-svelte'
  import type { MetricsApiPayload } from '$lib/server/metrics/service.js'
  import {
    buildWorkItems,
    computeDiffBlocks,
    enrichFlowRuns,
    fmtCompact,
    fmtCurrency,
    fmtInt,
    formatDurationMs,
    formatRelativeAge,
    niceMax,
    SEMANTIC_COLORS,
    type WorkItem,
    type WorkItemChurnBand,
  } from './charts.js'
  import { metricsStyles } from './styles.js'
  import WorkItemDetailDrawer from './WorkItemDetailDrawer.svelte'

  type Props = {
    metrics: MetricsApiPayload
    owner: string
    fromDate: string
    toDate: string
    initialWorkKey?: string | null
  }

  let { metrics, owner, fromDate, toDate, initialWorkKey = null }: Props = $props()

  // Filter, sort & selection state
  let statusFilter = $state<'all' | 'outliers' | 'bugs' | 'failed'>('all')
  let typeFilter = $state<'all' | 'issue' | 'pr' | 'branch'>('all')
  let bandFilter = $state<WorkItemChurnBand | null>(null)
  let searchQuery = $state('')
  let sortCol = $state<'cost' | 'runs' | 'loc' | 'duration' | 'defects' | 'recent'>('cost')
  let sortDir = $state<'desc' | 'asc'>('desc')
  let roiLocMode = $state<'net' | 'churn'>('net')
  let selectedWorkKey = $state<string | null>(null)
  let hoveredItem = $state<WorkItem | null>(null)

  $effect(() => {
    if (initialWorkKey) {
      selectedWorkKey = initialWorkKey
    }
  })

  const enrichedRuns = $derived(enrichFlowRuns(metrics.recentRuns))
  const summary = $derived(buildWorkItems(enrichedRuns))
  const workItems = $derived(summary.items)

  const selectedItem = $derived(
    selectedWorkKey ? (workItems.find((w) => w.key === selectedWorkKey) ?? null) : null,
  )

  const topOutliers = $derived(
    workItems.filter((w) => w.totalCostUsd > 0).slice(0, 3),
  )

  const bugCount = $derived(workItems.filter((w) => w.isBug).length)
  const failedCount = $derived(workItems.filter((w) => w.finalStatus !== 'success').length)

  // Filtered & sorted rows
  const filteredItems = $derived.by(() => {
    const q = searchQuery.trim().toLowerCase()
    const list = workItems.filter((item) => {
      if (statusFilter === 'outliers' && !item.isOutlier) return false
      if (statusFilter === 'bugs' && !item.isBug) return false
      if (statusFilter === 'failed' && item.finalStatus === 'success') return false
      if (typeFilter !== 'all' && item.type !== typeFilter) return false
      if (bandFilter && item.churnBand !== bandFilter) return false
      if (q) {
        const hay = [
          item.displayRef,
          item.title ?? '',
          item.branchName ?? '',
          item.repoLabel,
          item.workspaceKey,
          ...item.flowChain.map((s) => s.flowName),
        ]
          .join(' ')
          .toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })

    const mul = sortDir === 'desc' ? -1 : 1
    list.sort((a, b) => {
      if (sortCol === 'recent') return a.lastRunAt.localeCompare(b.lastRunAt) * mul
      const av =
        sortCol === 'cost'
          ? a.totalCostUsd
          : sortCol === 'runs'
            ? a.runCount
            : sortCol === 'loc'
              ? a.locChurn
              : sortCol === 'duration'
                ? a.totalDurationMs
                : a.defectsCaused
      const bv =
        sortCol === 'cost'
          ? b.totalCostUsd
          : sortCol === 'runs'
            ? b.runCount
            : sortCol === 'loc'
              ? b.locChurn
              : sortCol === 'duration'
                ? b.totalDurationMs
                : b.defectsCaused
      return (av - bv) * mul || (b.totalCostUsd - a.totalCostUsd)
    })
    return list
  })

  // Shared log-cost scale helpers
  const maxCost = $derived(niceMax(Math.max(1, ...workItems.map((w) => w.totalCostUsd))))

  function logCostNorm(costUsd: number): number {
    return Math.log1p(Math.max(0, costUsd)) / Math.max(1e-6, Math.log1p(maxCost))
  }

  function hashJitter(key: string, span: number): number {
    let h = 2166136261
    for (let i = 0; i < key.length; i += 1) {
      h ^= key.charCodeAt(i)
      h = Math.imul(h, 16777619)
    }
    return ((Math.abs(h) % 1000) / 1000 - 0.5) * span
  }

  function statusColor(status: WorkItem['finalStatus']): string {
    if (status === 'success') return SEMANTIC_COLORS.pos
    if (status === 'partial') return SEMANTIC_COLORS.warn
    return SEMANTIC_COLORS.neg
  }

  // Chart B: Cost Strip Plot with Outlier Flags
  const BW = 720
  const BH = 96
  const BM = { t: 18, r: 22, b: 24, l: 22 }
  const BPW = BW - BM.l - BM.r
  const stripTicks = $derived([0, 0.25, 0.5, 0.75, 1].map((t) => Math.expm1(t * Math.log1p(maxCost))))

  function costStripX(costUsd: number): number {
    return BM.l + logCostNorm(costUsd) * BPW
  }

  // Chart A: ROI Quadrant (Total Cost vs LOC)
  const AW = 440
  const AH = 216
  const AM = { t: 14, r: 18, b: 28, l: 48 }
  const APW = AW - AM.l - AM.r
  const APH = AH - AM.t - AM.b

  function roiLocVal(w: WorkItem): number {
    return roiLocMode === 'net' ? w.netLoc : w.locChurn
  }

  const roiLocBounds = $derived.by(() => {
    const vals = workItems.map((w) => roiLocVal(w))
    const rawMin = Math.min(0, ...vals)
    const rawMax = Math.max(200, ...vals)
    const maxV = niceMax(Math.max(Math.abs(rawMin), rawMax))
    return { min: rawMin < 0 ? -niceMax(Math.abs(rawMin)) : 0, max: maxV }
  })

  function roiX(costUsd: number): number {
    return AM.l + logCostNorm(costUsd) * APW
  }
  function roiY(loc: number): number {
    const span = Math.max(1e-6, roiLocBounds.max - roiLocBounds.min)
    return AM.t + APH - ((loc - roiLocBounds.min) / span) * APH
  }
  function roiRadius(runCount: number): number {
    return Math.min(11, 3.6 + Math.sqrt(Math.max(1, runCount)) * 2.2)
  }

  const roiP75X = $derived(roiX(summary.p75CostUsd))
  const roiP25Y = $derived(roiY(summary.p25Loc))

  // Chart C: Churn vs Cost (Run-Count Bands)
  const CW = 440
  const CH = 216
  const CM = { t: 14, r: 18, b: 28, l: 64 }
  const CPW = CW - CM.l - CM.r
  const CPH = CH - CM.t - CM.b
  const CHURN_BANDS: ReadonlyArray<{ id: WorkItemChurnBand; label: string }> = [
    { id: '6+', label: '6+ runs' },
    { id: '4-5', label: '4–5 runs' },
    { id: '2-3', label: '2–3 runs' },
    { id: '1', label: '1 run' },
  ]
  const maxLocChurn = $derived(Math.max(1, ...workItems.map((w) => w.locChurn)))

  function churnX(costUsd: number): number {
    return CM.l + logCostNorm(costUsd) * CPW
  }
  function churnBandY(band: WorkItemChurnBand): number {
    const idx = CHURN_BANDS.findIndex((b) => b.id === band)
    const bandH = CPH / CHURN_BANDS.length
    return CM.t + (idx < 0 ? 3 : idx) * bandH + bandH / 2
  }
  function churnRadius(locChurn: number): number {
    return 3.5 + Math.sqrt(Math.max(0, locChurn) / maxLocChurn) * 6.5
  }
  function retryFill(item: WorkItem): string {
    if (item.finalStatus === 'failed') return SEMANTIC_COLORS.neg
    const ratio = item.runCount > 0 ? item.retryCount / item.runCount : 0
    if (ratio >= 0.4) return SEMANTIC_COLORS.warn
    if (ratio > 0) return '#fbbf24'
    return SEMANTIC_COLORS.sky
  }

  function openWorkDrawer(key: string) {
    selectedWorkKey = key
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href)
      url.searchParams.set('tab', 'work')
      url.searchParams.set('work', key)
      replaceState(url, {})
    }
  }

  function closeWorkDrawer() {
    selectedWorkKey = null
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href)
      url.searchParams.delete('work')
      replaceState(url, {})
    }
  }

  function toggleSort(col: typeof sortCol) {
    if (sortCol === col) {
      sortDir = sortDir === 'desc' ? 'asc' : 'desc'
    } else {
      sortCol = col
      sortDir = 'desc'
    }
  }

  function clearAllFilters() {
    statusFilter = 'all'
    typeFilter = 'all'
    bandFilter = null
    searchQuery = ''
  }

  function exportFilteredCsv() {
    if (typeof document === 'undefined') return
    const headers = [
      'ref',
      'type',
      'title',
      'workspace',
      'repo',
      'flow_chain',
      'runs',
      'retries',
      'cost_usd',
      'lines_added',
      'lines_deleted',
      'duration_ms',
      'defects',
      'status',
      'outlier',
      'pr_url',
      'issue_ref',
      'last_run_at',
    ]
    const csvRows = [
      headers.join(','),
      ...filteredItems.map((w) =>
        [
          w.displayRef,
          w.type,
          w.title ?? '',
          w.workspaceKey,
          w.repoLabel,
          w.flowChain.map((s) => (s.count > 1 ? `${s.flowName} x${s.count}` : s.flowName)).join(' -> '),
          w.runCount,
          w.retryCount,
          w.totalCostUsd.toFixed(4),
          w.linesAdded,
          w.linesDeleted,
          w.totalDurationMs,
          w.defectsCaused,
          w.finalStatus,
          w.isOutlier ? 'true' : 'false',
          w.prUrl ?? '',
          w.issueRef ?? '',
          w.lastRunAt,
        ]
          .map((v) => `"${String(v).replaceAll('"', '""')}"`)
          .join(','),
      ),
    ]
    const blob = new Blob([csvRows.join('\n')], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `difflab-work-items-${fromDate}-${toDate}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  const hasActiveFilter = $derived(
    statusFilter !== 'all' || typeFilter !== 'all' || bandFilter !== null || searchQuery.trim() !== '',
  )
</script>

<!-- 1. Chart B: Cost Strip Plot with Outlier Flags + Top 3 Big Spenders ---- -->
{#if workItems.length > 0}
  <div class={metricsStyles.chartCard}>
    <div class={metricsStyles.chartHeader}>
      <div class="flex min-w-0 items-center gap-2">
        <span class={metricsStyles.chartTitle}>Work-Item Spend &amp; Outliers</span>
        <span class={`${metricsStyles.chartSub} truncate`}>
          {#if hoveredItem}
            {hoveredItem.displayRef} · {fmtCurrency(hoveredItem.totalCostUsd)} · {hoveredItem.runCount} run{hoveredItem.runCount === 1 ? '' : 's'} · +{fmtCompact(hoveredItem.linesAdded)}/-{fmtCompact(hoveredItem.linesDeleted)}
          {:else}
            P50 {fmtCurrency(summary.p50CostUsd)} · P90 {fmtCurrency(summary.p90CostUsd)} · Outlier ≥ {fmtCurrency(summary.outlierThresholdUsd)} ({summary.outlierCount})
          {/if}
        </span>
      </div>
      <div class="hidden items-center gap-1.5 font-mono text-[10px] md:flex">
        <span class="text-muted-foreground">Top spend:</span>
        {#each topOutliers as top (top.key)}
          <button
            type="button"
            class="cursor-pointer rounded border border-border bg-muted/40 px-1.5 py-0.5 text-foreground hover:bg-accent"
            onmouseenter={() => (hoveredItem = top)}
            onmouseleave={() => (hoveredItem = null)}
            onclick={() => openWorkDrawer(top.key)}
          >
            <span>{top.displayRef}</span>
            <span class="ml-1 text-rose-600 dark:text-rose-400">{fmtCurrency(top.totalCostUsd)}</span>
          </button>
        {/each}
      </div>
    </div>

    <div class={metricsStyles.chartBody}>
      <svg viewBox={`0 0 ${BW} ${BH}`} class="h-24 w-full">
        <!-- Axis & ticks -->
        {#each stripTicks as tick (tick)}
          {@const x = costStripX(tick)}
          <line
            x1={x}
            x2={x}
            y1={BM.t}
            y2={BH - BM.b}
            stroke="currentColor"
            class="text-border"
            stroke-opacity="0.5"
            shape-rendering="crispEdges"
          />
          <text
            x={x}
            y={BH - 7}
            text-anchor="middle"
            class="fill-muted-foreground font-mono text-[9px]"
          >
            {fmtCurrency(tick)}
          </text>
        {/each}

        <!-- P50 / P90 / Outlier vertical lines -->
        {#if summary.p50CostUsd > 0}
          {@const px50 = costStripX(summary.p50CostUsd)}
          <line
            x1={px50}
            x2={px50}
            y1={BM.t - 4}
            y2={BH - BM.b}
            stroke="currentColor"
            class="text-muted-foreground"
            stroke-width="1.25"
          />
          <text x={px50} y={BM.t - 7} text-anchor="middle" class="fill-muted-foreground font-mono text-[8px]">
            P50
          </text>
        {/if}

        {#if summary.p90CostUsd > 0}
          {@const px90 = costStripX(summary.p90CostUsd)}
          <line
            x1={px90}
            x2={px90}
            y1={BM.t - 4}
            y2={BH - BM.b}
            stroke={SEMANTIC_COLORS.warn}
            stroke-width="1.25"
            stroke-dasharray="3 2"
          />
          <text x={px90} y={BM.t - 7} text-anchor="middle" class="fill-amber-500 font-mono text-[8px]">
            P90
          </text>
        {/if}

        {#if summary.outlierThresholdUsd > 0}
          {@const pxOut = costStripX(summary.outlierThresholdUsd)}
          <line
            x1={pxOut}
            x2={pxOut}
            y1={BM.t - 4}
            y2={BH - BM.b}
            stroke={SEMANTIC_COLORS.neg}
            stroke-width="1.25"
            stroke-dasharray="2 2"
          />
        {/if}

        <!-- Work-item ticks / outlier diamonds -->
        {#each workItems as item (item.key)}
          {@const cx = costStripX(item.totalCostUsd)}
          {@const cy = BM.t + (BH - BM.t - BM.b) / 2 + hashJitter(item.key, 26)}
          {@const col = statusColor(item.finalStatus)}
          {@const isFocused = !hoveredItem || hoveredItem.key === item.key}
          <g
            class="cursor-pointer"
            opacity={isFocused ? 0.95 : 0.22}
            role="button"
            tabindex="0"
            aria-label={`Inspect ${item.displayRef}`}
            onmouseenter={() => (hoveredItem = item)}
            onmouseleave={() => (hoveredItem = null)}
            onclick={() => openWorkDrawer(item.key)}
            onkeydown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') openWorkDrawer(item.key)
            }}
          >
            {#if item.isOutlier}
              <polygon
                points={`${cx},${cy - 5.5} ${cx + 5.5},${cy} ${cx},${cy + 5.5} ${cx - 5.5},${cy}`}
                fill={col}
                stroke={SEMANTIC_COLORS.neg}
                stroke-width="1.5"
              >
                <title>{item.displayRef}: {fmtCurrency(item.totalCostUsd)} ({item.runCount} runs)</title>
              </polygon>
            {:else}
              <line
                x1={cx}
                x2={cx}
                y1={cy - 6}
                y2={cy + 6}
                stroke={col}
                stroke-width="2"
                stroke-linecap="round"
              >
                <title>{item.displayRef}: {fmtCurrency(item.totalCostUsd)} ({item.runCount} runs)</title>
              </line>
            {/if}
          </g>
        {/each}
      </svg>
    </div>
  </div>
{/if}

<!-- 2. Chart A (ROI Quadrant) + Chart C (Churn vs Cost Bands) side-by-side -- -->
{#if workItems.length > 0}
  <div class="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
    <!-- Chart A: ROI Quadrant (Total Cost vs LOC) -->
    <div class={metricsStyles.chartCard}>
      <div class={metricsStyles.chartHeader}>
        <span class={metricsStyles.chartTitle}>ROI Quadrant (Cost vs. LOC)</span>
        <div class="flex items-center gap-1.5">
          <span class={metricsStyles.chartSub}>Size = runs</span>
          <div class={metricsStyles.segmented}>
            <button
              type="button"
              class={roiLocMode === 'net'
                ? metricsStyles.segmentedItemActive
                : metricsStyles.segmentedItem}
              onclick={() => (roiLocMode = 'net')}
            >
              Net
            </button>
            <button
              type="button"
              class={roiLocMode === 'churn'
                ? metricsStyles.segmentedItemActive
                : metricsStyles.segmentedItem}
              onclick={() => (roiLocMode = 'churn')}
            >
              Churn
            </button>
          </div>
        </div>
      </div>

      <div class={metricsStyles.chartBody}>
        <svg viewBox={`0 0 ${AW} ${AH}`} class="h-52 w-full">
          <!-- Subtle rose wash on bottom-right "Money Pit" quadrant (high cost, low LOC) -->
          <rect
            x={roiP75X}
            y={roiP25Y}
            width={Math.max(0, AW - AM.r - roiP75X)}
            height={Math.max(0, AH - AM.b - roiP25Y)}
            fill={SEMANTIC_COLORS.neg}
            fill-opacity="0.06"
          />

          <!-- Quadrant labels -->
          <text x={AM.l + 5} y={AM.t + 11} class="fill-emerald-500/75 font-mono text-[8px]">
            HIGH LEVERAGE
          </text>
          <text
            x={AW - AM.r - 4}
            y={AH - AM.b - 5}
            text-anchor="end"
            class="fill-rose-500/80 font-mono text-[8px]"
          >
            MONEY PIT (HIGH $, LOW LOC)
          </text>

          <!-- Y gridlines -->
          {#each [roiLocBounds.min, 0, roiLocBounds.max / 2, roiLocBounds.max].filter((v, i, arr) => arr.indexOf(v) === i) as yTick (yTick)}
            {@const y = roiY(yTick)}
            <line
              x1={AM.l}
              x2={AW - AM.r}
              y1={y}
              y2={y}
              stroke="currentColor"
              class="text-border"
              stroke-opacity="0.45"
              shape-rendering="crispEdges"
            />
            <text
              x={AM.l - 5}
              y={y + 3}
              text-anchor="end"
              class="fill-muted-foreground font-mono text-[9px]"
            >
              {fmtCompact(yTick)}
            </text>
          {/each}

          <!-- X ticks -->
          {#each stripTicks as tick (tick)}
            {@const x = roiX(tick)}
            <text
              x={x}
              y={AH - 7}
              text-anchor="middle"
              class="fill-muted-foreground font-mono text-[9px]"
            >
              {fmtCurrency(tick)}
            </text>
          {/each}

          <!-- Threshold crosshairs: P75 cost & P25 LOC -->
          <line
            x1={roiP75X}
            x2={roiP75X}
            y1={AM.t}
            y2={AH - AM.b}
            stroke="currentColor"
            class="text-muted-foreground"
            stroke-dasharray="3 3"
            stroke-opacity="0.5"
          />
          <line
            x1={AM.l}
            x2={AW - AM.r}
            y1={roiP25Y}
            y2={roiP25Y}
            stroke="currentColor"
            class="text-muted-foreground"
            stroke-dasharray="3 3"
            stroke-opacity="0.5"
          />

          <!-- Work-item bubbles -->
          {#each workItems as item (item.key)}
            {@const cx = roiX(item.totalCostUsd)}
            {@const cy = roiY(roiLocVal(item))}
            {@const r = roiRadius(item.runCount)}
            {@const col = statusColor(item.finalStatus)}
            {@const isFocused = !hoveredItem || hoveredItem.key === item.key}
            <g
              class="cursor-pointer"
              opacity={isFocused ? 0.92 : 0.18}
              role="button"
              tabindex="0"
              aria-label={`Inspect ${item.displayRef}`}
              onmouseenter={() => (hoveredItem = item)}
              onmouseleave={() => (hoveredItem = null)}
              onclick={() => openWorkDrawer(item.key)}
              onkeydown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') openWorkDrawer(item.key)
              }}
            >
              {#if item.defectsCaused > 0}
                <circle
                  {cx}
                  {cy}
                  r={r + 2.5}
                  fill="none"
                  stroke={SEMANTIC_COLORS.neg}
                  stroke-width="1.3"
                  stroke-dasharray="2 2"
                />
              {/if}
              <circle
                {cx}
                {cy}
                {r}
                fill={col}
                fill-opacity="0.7"
                stroke={col}
                stroke-width="1.25"
              >
                <title>
                  {item.displayRef}: {fmtCurrency(item.totalCostUsd)} · {roiLocVal(item)} LOC · {item.runCount} run(s)
                </title>
              </circle>
              {#if item.isOutlier}
                <text
                  x={Math.min(AW - AM.r - 48, cx + r + 3)}
                  y={cy + 3}
                  class="fill-foreground font-mono text-[8.5px]"
                >
                  {item.displayRef.slice(0, 12)}
                </text>
              {/if}
            </g>
          {/each}
        </svg>
      </div>
    </div>

    <!-- Chart C: Churn vs Cost (Run-Count Bands) -->
    <div class={metricsStyles.chartCard}>
      <div class={metricsStyles.chartHeader}>
        <span class={metricsStyles.chartTitle}>Churn vs. Cost (Run-Count Bands)</span>
        <span class={metricsStyles.chartSub}>Amber = retries · ◆ = defect · click band to filter</span>
      </div>

      <div class={metricsStyles.chartBody}>
        <svg viewBox={`0 0 ${CW} ${CH}`} class="h-52 w-full">
          <!-- X ticks -->
          {#each stripTicks as tick (tick)}
            {@const x = churnX(tick)}
            <line
              x1={x}
              x2={x}
              y1={CM.t}
              y2={CH - CM.b}
              stroke="currentColor"
              class="text-border"
              stroke-opacity="0.45"
              shape-rendering="crispEdges"
            />
            <text
              x={x}
              y={CH - 7}
              text-anchor="middle"
              class="fill-muted-foreground font-mono text-[9px]"
            >
              {fmtCurrency(tick)}
            </text>
          {/each}

          <!-- Band lanes & clickable labels -->
          {#each CHURN_BANDS as band (band.id)}
            {@const y = churnBandY(band.id)}
            {@const isSelectedBand = bandFilter === band.id}
            <line
              x1={CM.l}
              x2={CW - CM.r}
              y1={y}
              y2={y}
              stroke="currentColor"
              class="text-border"
              stroke-opacity={isSelectedBand ? 0.9 : 0.4}
            />
            <text
              x={CM.l - 7}
              y={y + 3}
              text-anchor="end"
              role="button"
              tabindex="0"
              class={`cursor-pointer font-mono text-[9.5px] ${isSelectedBand ? 'fill-primary font-semibold' : 'fill-muted-foreground hover:fill-foreground'}`}
              onclick={() => (bandFilter = isSelectedBand ? null : band.id)}
              onkeydown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  bandFilter = isSelectedBand ? null : band.id
                }
              }}
            >
              {band.label}
            </text>
          {/each}

          <!-- Work-item dots/diamonds inside bands -->
          {#each workItems as item (item.key)}
            {@const cx = churnX(item.totalCostUsd)}
            {@const cy = churnBandY(item.churnBand) + hashJitter(item.key, 22)}
            {@const r = churnRadius(item.locChurn)}
            {@const fill = retryFill(item)}
            {@const dimmed =
              (bandFilter !== null && item.churnBand !== bandFilter) ||
              (hoveredItem !== null && hoveredItem.key !== item.key)}
            <g
              class="cursor-pointer"
              opacity={dimmed ? 0.18 : 0.92}
              role="button"
              tabindex="0"
              aria-label={`Inspect ${item.displayRef}`}
              onmouseenter={() => (hoveredItem = item)}
              onmouseleave={() => (hoveredItem = null)}
              onclick={() => openWorkDrawer(item.key)}
              onkeydown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') openWorkDrawer(item.key)
              }}
            >
              {#if item.defectsCaused > 0}
                <polygon
                  points={`${cx},${cy - r - 1} ${cx + r + 1},${cy} ${cx},${cy + r + 1} ${cx - r - 1},${cy}`}
                  fill={fill}
                  stroke={SEMANTIC_COLORS.neg}
                  stroke-width="1.4"
                >
                  <title>
                    {item.displayRef}: {item.runCount} runs ({item.retryCount} retries) · {fmtCurrency(item.totalCostUsd)} · {item.defectsCaused} defect(s)
                  </title>
                </polygon>
              {:else}
                <circle
                  {cx}
                  {cy}
                  {r}
                  fill={fill}
                  fill-opacity="0.72"
                  stroke={fill}
                  stroke-width="1.2"
                >
                  <title>
                    {item.displayRef}: {item.runCount} runs ({item.retryCount} retries) · {fmtCurrency(item.totalCostUsd)}
                  </title>
                </circle>
              {/if}
            </g>
          {/each}
        </svg>
      </div>
    </div>
  </div>
{/if}

<!-- 3. Work Items Table (Tickets, PRs, Branches rolled up with flow chains) -- -->
<div class={metricsStyles.panel}>
  <div class={metricsStyles.panelHeader}>
    <div class="flex flex-wrap items-center gap-2">
      <span class={metricsStyles.panelTitle}>
        Work Items ({filteredItems.length}{filteredItems.length !== workItems.length ? ` / ${workItems.length}` : ''})
      </span>

      <div class={metricsStyles.segmented}>
        <button
          type="button"
          class={statusFilter === 'all'
            ? metricsStyles.segmentedItemActive
            : metricsStyles.segmentedItem}
          onclick={() => (statusFilter = 'all')}
        >
          All
        </button>
        <button
          type="button"
          class={statusFilter === 'outliers'
            ? metricsStyles.segmentedItemActive
            : metricsStyles.segmentedItem}
          onclick={() => (statusFilter = 'outliers')}
        >
          Outliers ({summary.outlierCount})
        </button>
        <button
          type="button"
          class={statusFilter === 'bugs'
            ? metricsStyles.segmentedItemActive
            : metricsStyles.segmentedItem}
          onclick={() => (statusFilter = 'bugs')}
        >
          Bugs ({bugCount})
        </button>
        <button
          type="button"
          class={statusFilter === 'failed'
            ? metricsStyles.segmentedItemActive
            : metricsStyles.segmentedItem}
          onclick={() => (statusFilter = 'failed')}
        >
          Failed ({failedCount})
        </button>
      </div>

      <div class={metricsStyles.segmented}>
        {#each [{ id: 'all', label: 'All types' }, { id: 'issue', label: 'Issues' }, { id: 'pr', label: 'PRs' }, { id: 'branch', label: 'Branches' }] as const as t (t.id)}
          <button
            type="button"
            class={typeFilter === t.id
              ? metricsStyles.segmentedItemActive
              : metricsStyles.segmentedItem}
            onclick={() => (typeFilter = t.id)}
          >
            {t.label}
          </button>
        {/each}
      </div>
    </div>

    <div class="flex items-center gap-1.5">
      <div class="relative">
        <Search class="pointer-events-none absolute left-2 top-1.5 size-3 text-muted-foreground" />
        <input
          type="search"
          aria-label="Filter work items"
          placeholder="Search ref, PR, flow…"
          class={`${metricsStyles.searchInput} pl-6`}
          bind:value={searchQuery}
        />
      </div>
      <button
        type="button"
        class={metricsStyles.exportLink}
        onclick={exportFilteredCsv}
      >
        <Download class="size-3" aria-hidden="true" />
        CSV
      </button>
    </div>
  </div>

  {#if hasActiveFilter}
    <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/15 px-3 py-1">
      <div class="flex flex-wrap items-center gap-1.5">
        {#if statusFilter !== 'all'}
          <span class={metricsStyles.filterChip}>
            status: {statusFilter}
            <button type="button" class="cursor-pointer" onclick={() => (statusFilter = 'all')}>
              <X class="size-2.5" />
            </button>
          </span>
        {/if}
        {#if typeFilter !== 'all'}
          <span class={metricsStyles.filterChip}>
            type: {typeFilter}
            <button type="button" class="cursor-pointer" onclick={() => (typeFilter = 'all')}>
              <X class="size-2.5" />
            </button>
          </span>
        {/if}
        {#if bandFilter}
          <span class={metricsStyles.filterChip}>
            churn: {bandFilter} runs
            <button type="button" class="cursor-pointer" onclick={() => (bandFilter = null)}>
              <X class="size-2.5" />
            </button>
          </span>
        {/if}
        {#if searchQuery.trim()}
          <span class={metricsStyles.filterChip}>
            search: "{searchQuery.trim()}"
            <button type="button" class="cursor-pointer" onclick={() => (searchQuery = '')}>
              <X class="size-2.5" />
            </button>
          </span>
        {/if}
      </div>
      <button
        type="button"
        class="cursor-pointer font-mono text-[10px] text-muted-foreground hover:text-foreground hover:underline"
        onclick={clearAllFilters}
      >
        Clear
      </button>
    </div>
  {/if}

  <div class={metricsStyles.tableWrap}>
    <table class={metricsStyles.table}>
      <thead>
        <tr>
          <th class={metricsStyles.th}>Work Item / PR</th>
          <th class={metricsStyles.th}>Workspace</th>
          <th class={metricsStyles.th}>Flow Chain</th>
          <th class={`${metricsStyles.thSortable} text-right`} onclick={() => toggleSort('runs')}>
            Runs {sortCol === 'runs' ? (sortDir === 'desc' ? '↓' : '↑') : ''}
          </th>
          <th class={`${metricsStyles.thSortable} text-right`} onclick={() => toggleSort('cost')}>
            Cost {sortCol === 'cost' ? (sortDir === 'desc' ? '↓' : '↑') : ''}
          </th>
          <th class={`${metricsStyles.thSortable} text-right`} onclick={() => toggleSort('loc')}>
            LOC diffstat {sortCol === 'loc' ? (sortDir === 'desc' ? '↓' : '↑') : ''}
          </th>
          <th class={`${metricsStyles.thSortable} text-right`} onclick={() => toggleSort('duration')}>
            Duration {sortCol === 'duration' ? (sortDir === 'desc' ? '↓' : '↑') : ''}
          </th>
          <th class={`${metricsStyles.thSortable} text-right`} onclick={() => toggleSort('defects')}>
            Defects {sortCol === 'defects' ? (sortDir === 'desc' ? '↓' : '↑') : ''}
          </th>
          <th class={metricsStyles.th}>Status</th>
          <th class={`${metricsStyles.thSortable} text-right`} onclick={() => toggleSort('recent')}>
            Last Run {sortCol === 'recent' ? (sortDir === 'desc' ? '↓' : '↑') : ''}
          </th>
        </tr>
      </thead>
      <tbody>
        {#each filteredItems as item (item.key)}
          {@const diff = computeDiffBlocks(item.linesAdded, item.linesDeleted, 5)}
          {@const isHighCost = summary.p90CostUsd > 0 && item.totalCostUsd >= summary.p90CostUsd}
          <tr
            class="cursor-pointer transition-colors hover:bg-muted/35"
            onmouseenter={() => (hoveredItem = item)}
            onmouseleave={() => (hoveredItem = null)}
            onclick={() => openWorkDrawer(item.key)}
          >
            <td class={`${metricsStyles.td} max-w-[320px]`}>
              <div class="flex flex-col gap-0.5">
                <div class="flex items-center gap-1.5">
                  {#if item.issueRef}
                    <a
                      href={`https://linear.app/issue/${encodeURIComponent(item.issueRef)}`}
                      target="_blank"
                      rel="noreferrer"
                      class="shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] font-semibold text-foreground hover:underline"
                      onclick={(e) => e.stopPropagation()}
                    >
                      {item.issueRef}
                    </a>
                  {/if}
                  {#if item.isOutlier}
                    <span class="shrink-0 rounded bg-rose-500/15 px-1 py-0.5 text-[9px] font-semibold text-rose-600 dark:text-rose-400">
                      OUTLIER
                    </span>
                  {/if}
                  {#if item.isBug}
                    <span class="shrink-0 rounded bg-amber-500/15 px-1 py-0.5 text-[9px] font-semibold text-amber-600 dark:text-amber-400">
                      BUG
                    </span>
                  {/if}
                  {#if item.prUrl}
                    <a
                      href={item.prUrl}
                      target="_blank"
                      rel="noreferrer"
                      class="inline-flex min-w-0 items-center gap-1 truncate font-sans text-xs font-medium text-foreground hover:underline"
                      title={item.title ?? item.prUrl}
                      onclick={(e) => e.stopPropagation()}
                    >
                      <span class="truncate">{item.title ?? `${item.repoLabel} #${item.prNumber}`}</span>
                      <ExternalLink class="size-3 shrink-0 text-muted-foreground" />
                    </a>
                  {:else}
                    <span class="truncate font-sans text-xs text-muted-foreground">
                      {item.title ?? item.branchName ?? item.displayRef}
                    </span>
                  {/if}
                </div>
                <span class="truncate text-[10px] text-muted-foreground">
                  {item.repoLabel}{item.prNumber ? ` · #${item.prNumber}` : ''}
                </span>
              </div>
            </td>

            <td class={metricsStyles.td}>
              <a
                href={`/${encodeURIComponent(owner)}/${encodeURIComponent(item.workspaceKey)}/metrics?granularity=${metrics.granularity}&from=${fromDate}&to=${toDate}`}
                class="inline-flex items-center gap-1.5 hover:underline"
                onclick={(e) => e.stopPropagation()}
              >
                <span
                  class="inline-block size-2 shrink-0 rounded-full"
                  style={`background: ${item.workspaceColor}`}
                ></span>
                <span>{item.workspaceKey}</span>
              </a>
            </td>

            <td class={`${metricsStyles.td} max-w-[240px]`}>
              <div class="flex flex-wrap items-center gap-1 text-[10px]">
                {#each item.flowChain as step, idx (`${item.key}-${idx}`)}
                  {#if idx > 0}
                    <span class="text-muted-foreground">→</span>
                  {/if}
                  <span class="inline-flex items-center gap-1 rounded bg-muted/60 px-1 py-0.25">
                    <span
                      class="inline-block size-1.5 rounded-full"
                      style={`background: ${step.color}`}
                    ></span>
                    <span class="text-foreground">{step.flowName}</span>
                    {#if step.count > 1}
                      <span
                        class={step.hasRetryFailure
                          ? 'font-semibold text-amber-600 dark:text-amber-400'
                          : 'text-muted-foreground'}
                      >
                        ×{step.count}
                      </span>
                    {/if}
                  </span>
                {/each}
              </div>
            </td>

            <td class={`${metricsStyles.td} text-right`}>
              <span
                class={item.runCount >= 6
                  ? 'rounded bg-rose-500/15 px-1.5 py-0.5 font-semibold text-rose-600 dark:text-rose-400'
                  : item.runCount >= 4
                    ? 'rounded bg-amber-500/15 px-1.5 py-0.5 font-semibold text-amber-600 dark:text-amber-400'
                    : 'text-foreground'}
              >
                {item.runCount}
              </span>
            </td>

            <td
              class={`${metricsStyles.td} text-right font-semibold ${isHighCost ? 'text-rose-600 dark:text-rose-400' : item.totalCostUsd > 0 ? 'text-sky-600 dark:text-sky-400' : 'text-muted-foreground'}`}
            >
              {item.totalCostUsd > 0 ? fmtCurrency(item.totalCostUsd) : '—'}
            </td>

            <td class={`${metricsStyles.td} text-right`}>
              {#if item.locChurn > 0}
                <div class="inline-flex items-center gap-1.5">
                  <span class={metricsStyles.diffAdd}>+{fmtCompact(item.linesAdded)}</span>
                  <span class={metricsStyles.diffDel}>-{fmtCompact(item.linesDeleted)}</span>
                  <span class={metricsStyles.diffBlocks} aria-hidden="true">
                    {#each Array(diff.green) as _, i (`wtg-${i}`)}
                      <span class={metricsStyles.diffBlockAdd}></span>
                    {/each}
                    {#each Array(diff.red) as _, i (`wtr-${i}`)}
                      <span class={metricsStyles.diffBlockDel}></span>
                    {/each}
                  </span>
                </div>
              {:else}
                <span class="text-muted-foreground">—</span>
              {/if}
            </td>

            <td class={`${metricsStyles.tdMuted} text-right`}>
              {formatDurationMs(item.totalDurationMs)}
            </td>

            <td class={`${metricsStyles.td} text-right`}>
              {#if item.defectsCaused > 0}
                <span class="rounded bg-rose-500/15 px-1.5 py-0.5 font-semibold text-rose-600 dark:text-rose-400">
                  {item.defectsCaused}
                </span>
              {:else}
                <span class="text-muted-foreground">—</span>
              {/if}
            </td>

            <td class={metricsStyles.td}>
              {#if item.finalStatus === 'success'}
                <CheckCircle2 class="size-3.5 text-emerald-500" aria-label="Succeeded" />
              {:else if item.finalStatus === 'partial'}
                <AlertTriangle class="size-3.5 text-amber-500" aria-label="Partial" />
              {:else}
                <XCircle class="size-3.5 text-rose-500" aria-label="Failed" />
              {/if}
            </td>

            <td class={`${metricsStyles.tdMuted} text-right`} title={item.lastRunAt}>
              {formatRelativeAge(item.lastRunAt)}
            </td>
          </tr>
        {:else}
          <tr>
            <td colspan="10" class={`${metricsStyles.tdMuted} text-center`}>
              No work items match the current filter.
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
</div>

<WorkItemDetailDrawer
  item={selectedItem}
  {owner}
  {fromDate}
  {toDate}
  granularity={metrics.granularity}
  onClose={closeWorkDrawer}
/>
