<script lang="ts">
  import {
    colorForSeriesKey,
    fmtCompact,
    fmtCurrency,
    niceMax,
    SEMANTIC_COLORS,
    type SliceDimension,
    type WorkItem,
    type WorkItemChurnBand,
    type WorkItemsSummary,
  } from './charts.js'
  import { metricsStyles } from './styles.js'

  type Props = {
    summary: WorkItemsSummary
    sliceBy?: SliceDimension
    hoveredSeries?: string | null
    onHoverSeries?: (key: string | null) => void
    onSelectItem: (item: WorkItem) => void
  }

  let {
    summary,
    sliceBy = 'off',
    hoveredSeries = null,
    onHoverSeries,
    onSelectItem,
  }: Props = $props()

  let roiLocMode = $state<'net' | 'churn'>('net')
  let hoveredItem = $state<WorkItem | null>(null)
  let selectedBand = $state<WorkItemChurnBand | null>(null)

  const workItems = $derived(summary.items)
  const topOutliers = $derived(workItems.filter((w) => w.totalCostUsd > 0).slice(0, 3))
  const maxCost = $derived(niceMax(Math.max(1, ...workItems.map((w) => w.totalCostUsd))))

  function sliceKeyForItem(item: WorkItem): string | null {
    if (sliceBy === 'workspace') return item.workspaceKey
    if (sliceBy === 'repo') return item.runs[0]?.repoSlug ?? 'unscoped'
    if (sliceBy === 'flow') return item.flowChain.at(-1)?.flowName ?? item.runs[0]?.flowName ?? null
    if (sliceBy === 'ownership') return item.runs[0]?.ownerType ?? 'user'
    if (sliceBy === 'harness') return item.runs[0]?.harness ?? 'unrecorded'
    if (sliceBy === 'model') return item.runs[0]?.models[0] ?? 'unrecorded'
    return null
  }

  function statusColor(status: WorkItem['finalStatus']): string {
    if (status === 'success') return SEMANTIC_COLORS.pos
    if (status === 'partial') return SEMANTIC_COLORS.warn
    return SEMANTIC_COLORS.neg
  }

  function itemColor(item: WorkItem, fallbackRetry = false): string {
    const sk = sliceKeyForItem(item)
    if (sk) return colorForSeriesKey(sk)
    if (fallbackRetry) {
      if (item.finalStatus === 'failed') return SEMANTIC_COLORS.neg
      const ratio = item.runCount > 0 ? item.retryCount / item.runCount : 0
      if (ratio >= 0.4) return SEMANTIC_COLORS.warn
      if (ratio > 0) return '#fbbf24'
      return SEMANTIC_COLORS.sky
    }
    return statusColor(item.finalStatus)
  }

  function itemDimmed(item: WorkItem): boolean {
    if (hoveredItem && hoveredItem.key !== item.key) return true
    if (hoveredSeries) {
      const sk = sliceKeyForItem(item)
      if (sk && sk !== hoveredSeries) return true
    }
    if (selectedBand && item.churnBand !== selectedBand) return true
    return false
  }

  function handleEnter(item: WorkItem) {
    hoveredItem = item
    const sk = sliceKeyForItem(item)
    if (sk) onHoverSeries?.(sk)
  }

  function handleLeave() {
    hoveredItem = null
    if (sliceBy !== 'off') onHoverSeries?.(null)
  }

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

  // Chart B: Cost Strip Plot with Outlier Flags
  const BW = 720
  const BH = 96
  const BM = { t: 18, r: 22, b: 24, l: 22 }
  const BPW = BW - BM.l - BM.r
  const stripTicks = $derived(
    [0, 0.25, 0.5, 0.75, 1].map((t) => Math.expm1(t * Math.log1p(maxCost))),
  )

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
</script>

{#if workItems.length > 0}
  <!-- 1. Work-Item Spend & Outlier Strip Plot -->
  <div class={metricsStyles.chartCardPadded}>
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex min-w-0 items-center gap-2.5">
        <span class="text-xs font-semibold text-foreground">Work-Item Spend &amp; Outliers</span>
        <span class={`${metricsStyles.chartSub} truncate`}>
          {#if hoveredItem}
            {hoveredItem.displayRef} ({hoveredItem.workspaceKey}) · {fmtCurrency(
              hoveredItem.totalCostUsd,
            )} · {hoveredItem.runCount} run{hoveredItem.runCount === 1 ? '' : 's'} · +{fmtCompact(
              hoveredItem.linesAdded,
            )}/-{fmtCompact(hoveredItem.linesDeleted)}
          {:else}
            P50 {fmtCurrency(summary.p50CostUsd)} · P90 {fmtCurrency(summary.p90CostUsd)} · Outlier ≥
            {fmtCurrency(summary.outlierThresholdUsd)} ({summary.outlierCount})
          {/if}
        </span>
      </div>
      <div class="hidden items-center gap-1.5 font-mono text-[10px] md:flex">
        <span class="text-muted-foreground">Top spend:</span>
        {#each topOutliers as top (top.key)}
          <button
            type="button"
            class="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border/60 bg-muted/40 px-2 py-0.5 text-foreground hover:bg-accent"
            onmouseenter={() => handleEnter(top)}
            onmouseleave={handleLeave}
            onclick={() => onSelectItem(top)}
          >
            {#if sliceBy !== 'off'}
              <span
                class="inline-block size-1.5 rounded-full"
                style={`background: ${itemColor(top)}`}
              ></span>
            {/if}
            <span>{top.displayRef}</span>
            <span class="text-rose-600 dark:text-rose-400">{fmtCurrency(top.totalCostUsd)}</span>
          </button>
        {/each}
      </div>
    </div>

    <div>
      <svg viewBox={`0 0 ${BW} ${BH}`} class="h-24 w-full">
        {#each stripTicks as tick (tick)}
          {@const x = costStripX(tick)}
          <line
            x1={x}
            x2={x}
            y1={BM.t}
            y2={BH - BM.b}
            stroke="currentColor"
            class="text-border"
            stroke-opacity="0.45"
            stroke-dasharray="2 4"
            shape-rendering="crispEdges"
          />
          <text
            {x}
            y={BH - 7}
            text-anchor="middle"
            class="fill-muted-foreground font-mono text-[9px]"
          >
            {fmtCurrency(tick)}
          </text>
        {/each}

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
          <text
            x={px50}
            y={BM.t - 7}
            text-anchor="middle"
            class="fill-muted-foreground font-mono text-[8px]"
          >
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
          <text
            x={px90}
            y={BM.t - 7}
            text-anchor="middle"
            class="fill-amber-500 font-mono text-[8px]"
          >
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

        {#each workItems as item (item.key)}
          {@const cx = costStripX(item.totalCostUsd)}
          {@const cy = BM.t + (BH - BM.t - BM.b) / 2 + hashJitter(item.key, 26)}
          {@const col = itemColor(item)}
          <g
            class="cursor-pointer"
            opacity={itemDimmed(item) ? 0.16 : 0.95}
            role="button"
            tabindex="0"
            aria-label={`Inspect ${item.displayRef}`}
            onmouseenter={() => handleEnter(item)}
            onmouseleave={handleLeave}
            onclick={() => onSelectItem(item)}
            onkeydown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') onSelectItem(item)
            }}
          >
            {#if item.isOutlier}
              <polygon
                points={`${cx},${cy - 5.5} ${cx + 5.5},${cy} ${cx},${cy + 5.5} ${cx - 5.5},${cy}`}
                fill={col}
                stroke={SEMANTIC_COLORS.neg}
                stroke-width="1.5"
              >
                <title
                  >{item.displayRef} ({item.workspaceKey}): {fmtCurrency(item.totalCostUsd)} ({item.runCount}
                  runs)</title
                >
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
                <title
                  >{item.displayRef} ({item.workspaceKey}): {fmtCurrency(item.totalCostUsd)} ({item.runCount}
                  runs)</title
                >
              </line>
            {/if}
          </g>
        {/each}
      </svg>
    </div>
  </div>

  <!-- 2. ROI Quadrant + Churn vs Cost side-by-side -->
  <div class="grid grid-cols-1 gap-5 lg:grid-cols-2">
    <!-- ROI Quadrant (Total Cost vs LOC) -->
    <div class={metricsStyles.chartCardPadded}>
      <div class="flex items-center justify-between gap-2">
        <span class="text-xs font-semibold text-foreground"
          >Work-Item ROI Quadrant (Cost vs. LOC)</span
        >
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

      <div>
        <svg viewBox={`0 0 ${AW} ${AH}`} class="h-52 w-full">
          <rect
            x={roiP75X}
            y={roiP25Y}
            width={Math.max(0, AW - AM.r - roiP75X)}
            height={Math.max(0, AH - AM.b - roiP25Y)}
            fill={SEMANTIC_COLORS.neg}
            fill-opacity="0.06"
          />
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

          {#each [roiLocBounds.min, 0, roiLocBounds.max / 2, roiLocBounds.max].filter((v, i, arr) => arr.indexOf(v) === i) as yTick (yTick)}
            {@const y = roiY(yTick)}
            <line
              x1={AM.l}
              x2={AW - AM.r}
              y1={y}
              y2={y}
              stroke="currentColor"
              class="text-border"
              stroke-opacity="0.4"
              stroke-dasharray="2 4"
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

          {#each stripTicks as tick (tick)}
            {@const x = roiX(tick)}
            <text
              {x}
              y={AH - 7}
              text-anchor="middle"
              class="fill-muted-foreground font-mono text-[9px]"
            >
              {fmtCurrency(tick)}
            </text>
          {/each}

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

          {#each workItems as item (item.key)}
            {@const cx = roiX(item.totalCostUsd)}
            {@const cy = roiY(roiLocVal(item))}
            {@const r = roiRadius(item.runCount)}
            {@const col = itemColor(item)}
            <g
              class="cursor-pointer"
              opacity={itemDimmed(item) ? 0.16 : 0.92}
              role="button"
              tabindex="0"
              aria-label={`Inspect ${item.displayRef}`}
              onmouseenter={() => handleEnter(item)}
              onmouseleave={handleLeave}
              onclick={() => onSelectItem(item)}
              onkeydown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') onSelectItem(item)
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
              <circle {cx} {cy} {r} fill={col} fill-opacity="0.7" stroke={col} stroke-width="1.25">
                <title>
                  {item.displayRef} ({item.workspaceKey}): {fmtCurrency(item.totalCostUsd)} · {roiLocVal(
                    item,
                  )} LOC · {item.runCount} run(s)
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

    <!-- Churn vs Cost (Run-Count Bands) -->
    <div class={metricsStyles.chartCardPadded}>
      <div class="flex items-center justify-between gap-2">
        <span class="text-xs font-semibold text-foreground">Work-Item Churn vs. Cost</span>
        <span class={metricsStyles.chartSub}>
          {#if selectedBand}
            Highlighting {selectedBand} runs · click band to reset
          {:else}
            {sliceBy === 'off' ? 'Amber = retries' : `Colored by ${sliceBy}`} · ◆ = defect
          {/if}
        </span>
      </div>

      <div>
        <svg viewBox={`0 0 ${CW} ${CH}`} class="h-52 w-full">
          {#each stripTicks as tick (tick)}
            {@const x = churnX(tick)}
            <line
              x1={x}
              x2={x}
              y1={CM.t}
              y2={CH - CM.b}
              stroke="currentColor"
              class="text-border"
              stroke-opacity="0.4"
              stroke-dasharray="2 4"
              shape-rendering="crispEdges"
            />
            <text
              {x}
              y={CH - 7}
              text-anchor="middle"
              class="fill-muted-foreground font-mono text-[9px]"
            >
              {fmtCurrency(tick)}
            </text>
          {/each}

          {#each CHURN_BANDS as band (band.id)}
            {@const y = churnBandY(band.id)}
            {@const isSel = selectedBand === band.id}
            <line
              x1={CM.l}
              x2={CW - CM.r}
              y1={y}
              y2={y}
              stroke="currentColor"
              class="text-border"
              stroke-opacity={isSel ? 0.9 : 0.4}
            />
            <text
              x={CM.l - 7}
              y={y + 3}
              text-anchor="end"
              role="button"
              tabindex="0"
              class={`cursor-pointer font-mono text-[9.5px] ${isSel ? 'fill-primary font-semibold' : 'fill-muted-foreground hover:fill-foreground'}`}
              onclick={() => (selectedBand = isSel ? null : band.id)}
              onkeydown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') selectedBand = isSel ? null : band.id
              }}
            >
              {band.label}
            </text>
          {/each}

          {#each workItems as item (item.key)}
            {@const cx = churnX(item.totalCostUsd)}
            {@const cy = churnBandY(item.churnBand) + hashJitter(item.key, 22)}
            {@const r = churnRadius(item.locChurn)}
            {@const fill = itemColor(item, true)}
            <g
              class="cursor-pointer"
              opacity={itemDimmed(item) ? 0.16 : 0.92}
              role="button"
              tabindex="0"
              aria-label={`Inspect ${item.displayRef}`}
              onmouseenter={() => handleEnter(item)}
              onmouseleave={handleLeave}
              onclick={() => onSelectItem(item)}
              onkeydown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') onSelectItem(item)
              }}
            >
              {#if item.defectsCaused > 0}
                <polygon
                  points={`${cx},${cy - r - 1} ${cx + r + 1},${cy} ${cx},${cy + r + 1} ${cx - r - 1},${cy}`}
                  {fill}
                  stroke={SEMANTIC_COLORS.neg}
                  stroke-width="1.4"
                >
                  <title>
                    {item.displayRef} ({item.workspaceKey}): {item.runCount} runs ({item.retryCount} retries)
                    · {fmtCurrency(item.totalCostUsd)} · {item.defectsCaused} defect(s)
                  </title>
                </polygon>
              {:else}
                <circle {cx} {cy} {r} {fill} fill-opacity="0.72" stroke={fill} stroke-width="1.2">
                  <title>
                    {item.displayRef} ({item.workspaceKey}): {item.runCount} runs ({item.retryCount} retries)
                    · {fmtCurrency(item.totalCostUsd)}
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
