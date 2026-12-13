<!-- Work-item ROI quadrant scatter plotting total LLM spend against net or churn LOC with P75/P25 crosshairs. -->
<script lang="ts">
  import {
    fmtCompact,
    fmtCurrency,
    SEMANTIC_COLORS,
    type WorkItem,
  } from '$lib/metrics/view-models.js'
  import {
    ROI_QUADRANT_GEOMETRY,
    type MetricsWorkChartsPresenter,
  } from '$lib/metrics/presenter.svelte.js'
  import { metricsStyles } from '../styles.js'

  type Props = {
    presenter: MetricsWorkChartsPresenter
    onSelectItem: (item: WorkItem) => void
  }

  let { presenter, onSelectItem }: Props = $props()

  const { width: AW, height: AH, margin: AM } = ROI_QUADRANT_GEOMETRY
</script>

<div class={metricsStyles.chartCardPadded}>
  <div class="flex items-center justify-between gap-2">
    <span class="text-xs font-semibold text-foreground">
      Work-Item ROI Quadrant (Cost vs. LOC)
    </span>
    <div class="flex items-center gap-1.5">
      <span class={metricsStyles.chartSub}>Size = runs</span>
      <div class={metricsStyles.segmented}>
        <button
          type="button"
          class={presenter.roiLocMode === 'net'
            ? metricsStyles.segmentedItemActive
            : metricsStyles.segmentedItem}
          onclick={() => (presenter.roiLocMode = 'net')}
        >
          Net
        </button>
        <button
          type="button"
          class={presenter.roiLocMode === 'churn'
            ? metricsStyles.segmentedItemActive
            : metricsStyles.segmentedItem}
          onclick={() => (presenter.roiLocMode = 'churn')}
        >
          Churn
        </button>
      </div>
    </div>
  </div>

  <div>
    <svg viewBox={`0 0 ${AW} ${AH}`} class="h-52 w-full">
      <rect
        x={presenter.roiP75X}
        y={presenter.roiP25Y}
        width={Math.max(0, AW - AM.r - presenter.roiP75X)}
        height={Math.max(0, AH - AM.b - presenter.roiP25Y)}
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

      {#each [presenter.roiLocBounds.min, 0, presenter.roiLocBounds.max / 2, presenter.roiLocBounds.max].filter((v, i, arr) => arr.indexOf(v) === i) as yTick (yTick)}
        {@const y = presenter.roiY(yTick)}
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

      {#each presenter.stripTicks as tick (tick)}
        {@const x = presenter.roiX(tick)}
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
        x1={presenter.roiP75X}
        x2={presenter.roiP75X}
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
        y1={presenter.roiP25Y}
        y2={presenter.roiP25Y}
        stroke="currentColor"
        class="text-muted-foreground"
        stroke-dasharray="3 3"
        stroke-opacity="0.5"
      />

      {#each presenter.workItems as item (item.key)}
        {@const cx = presenter.roiX(item.totalCostUsd)}
        {@const cy = presenter.roiY(presenter.roiLocVal(item))}
        {@const r = presenter.roiRadius(item.runCount)}
        {@const col = presenter.itemColor(item)}
        <g
          class="cursor-pointer"
          opacity={presenter.itemDimmed(item) ? 0.16 : 0.92}
          role="button"
          tabindex="0"
          aria-label={`Inspect ${item.displayRef}`}
          onmouseenter={() => presenter.handleEnter(item)}
          onmouseleave={() => presenter.handleLeave()}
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
              {item.displayRef} ({item.workspaceKey}): {fmtCurrency(item.totalCostUsd)} · {presenter.roiLocVal(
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
