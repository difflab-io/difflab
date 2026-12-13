<!-- Log-scaled strip plot showing per-work-item spend distribution with P50, P90, and outlier flags. -->
<script lang="ts">
  import {
    fmtCompact,
    fmtCurrency,
    SEMANTIC_COLORS,
    type WorkItem,
  } from '$lib/metrics/view-models.js'
  import {
    STRIP_PLOT_GEOMETRY,
    type MetricsWorkChartsPresenter,
  } from '$lib/metrics/presenter.svelte.js'
  import { metricsStyles } from '../styles.js'

  type Props = {
    presenter: MetricsWorkChartsPresenter
    onSelectItem: (item: WorkItem) => void
  }

  let { presenter, onSelectItem }: Props = $props()

  const { width: BW, height: BH, margin: BM } = STRIP_PLOT_GEOMETRY
</script>

<div class={metricsStyles.chartCardPadded}>
  <div class="flex flex-wrap items-center justify-between gap-2">
    <div class="flex min-w-0 items-center gap-2.5">
      <span class="text-xs font-semibold text-foreground">Work-Item Spend &amp; Outliers</span>
      <span class={`${metricsStyles.chartSub} truncate`}>
        {#if presenter.hoveredItem}
          {presenter.hoveredItem.displayRef} ({presenter.hoveredItem.workspaceKey}) · {fmtCurrency(
            presenter.hoveredItem.totalCostUsd,
          )} · {presenter.hoveredItem.runCount} run{presenter.hoveredItem.runCount === 1 ? '' : 's'}
          · +{fmtCompact(presenter.hoveredItem.linesAdded)}/-{fmtCompact(
            presenter.hoveredItem.linesDeleted,
          )}
        {:else}
          P50 {fmtCurrency(presenter.summary.p50CostUsd)} · P90 {fmtCurrency(
            presenter.summary.p90CostUsd,
          )} · Outlier ≥ {fmtCurrency(presenter.summary.outlierThresholdUsd)} ({presenter.summary
            .outlierCount})
        {/if}
      </span>
    </div>
    <div class="hidden items-center gap-1.5 font-mono text-[10px] md:flex">
      <span class="text-muted-foreground">Top spend:</span>
      {#each presenter.topOutliers as top (top.key)}
        <button
          type="button"
          class="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border/60 bg-muted/40 px-2 py-0.5 text-foreground hover:bg-accent"
          onmouseenter={() => presenter.handleEnter(top)}
          onmouseleave={() => presenter.handleLeave()}
          onclick={() => onSelectItem(top)}
        >
          {#if presenter.sliceBy !== 'off'}
            <span
              class="inline-block size-1.5 rounded-full"
              style={`background: ${presenter.itemColor(top)}`}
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
      {#each presenter.stripTicks as tick (tick)}
        {@const x = presenter.costStripX(tick)}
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

      {#if presenter.summary.p50CostUsd > 0}
        {@const px50 = presenter.costStripX(presenter.summary.p50CostUsd)}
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

      {#if presenter.summary.p90CostUsd > 0}
        {@const px90 = presenter.costStripX(presenter.summary.p90CostUsd)}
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

      {#if presenter.summary.outlierThresholdUsd > 0}
        {@const pxOut = presenter.costStripX(presenter.summary.outlierThresholdUsd)}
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

      {#each presenter.workItems as item (item.key)}
        {@const cx = presenter.costStripX(item.totalCostUsd)}
        {@const cy = BM.t + (BH - BM.t - BM.b) / 2 + presenter.hashJitter(item.key, 26)}
        {@const col = presenter.itemColor(item)}
        <g
          class="cursor-pointer"
          opacity={presenter.itemDimmed(item) ? 0.16 : 0.95}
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
          {#if item.isOutlier}
            <polygon
              points={`${cx},${cy - 5.5} ${cx + 5.5},${cy} ${cx},${cy + 5.5} ${cx - 5.5},${cy}`}
              fill={col}
              stroke={SEMANTIC_COLORS.neg}
              stroke-width="1.5"
            >
              <title>
                {item.displayRef} ({item.workspaceKey}): {fmtCurrency(item.totalCostUsd)} ({item.runCount}
                runs)
              </title>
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
              <title>
                {item.displayRef} ({item.workspaceKey}): {fmtCurrency(item.totalCostUsd)} ({item.runCount}
                runs)
              </title>
            </line>
          {/if}
        </g>
      {/each}
    </svg>
  </div>
</div>
