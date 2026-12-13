<!-- Run-count band plot comparing work-item retry churn and defect diamonds against LLM spend. -->
<script lang="ts">
  import { fmtCurrency, SEMANTIC_COLORS, type WorkItem } from '$lib/metrics/view-models.js'
  import {
    CHURN_BAND_GEOMETRY,
    WORK_ITEM_CHURN_BANDS,
    type MetricsWorkChartsPresenter,
  } from '$lib/metrics/presenter.svelte.js'
  import { metricsStyles } from '../styles.js'

  type Props = {
    presenter: MetricsWorkChartsPresenter
    onSelectItem: (item: WorkItem) => void
  }

  let { presenter, onSelectItem }: Props = $props()

  const { width: CW, height: CH, margin: CM } = CHURN_BAND_GEOMETRY
</script>

<div class={metricsStyles.chartCardPadded}>
  <div class="flex items-center justify-between gap-2">
    <span class="text-xs font-semibold text-foreground">Work-Item Churn vs. Cost</span>
    <span class={metricsStyles.chartSub}>
      {#if presenter.selectedBand}
        Highlighting {presenter.selectedBand} runs · click band to reset
      {:else}
        {presenter.sliceBy === 'off' ? 'Amber = retries' : `Colored by ${presenter.sliceBy}`} · ◆ = defect
      {/if}
    </span>
  </div>

  <div>
    <svg viewBox={`0 0 ${CW} ${CH}`} class="h-52 w-full">
      {#each presenter.stripTicks as tick (tick)}
        {@const x = presenter.churnX(tick)}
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

      {#each WORK_ITEM_CHURN_BANDS as band (band.id)}
        {@const y = presenter.churnBandY(band.id)}
        {@const isSel = presenter.selectedBand === band.id}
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
          onclick={() => (presenter.selectedBand = isSel ? null : band.id)}
          onkeydown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') presenter.selectedBand = isSel ? null : band.id
          }}
        >
          {band.label}
        </text>
      {/each}

      {#each presenter.workItems as item (item.key)}
        {@const cx = presenter.churnX(item.totalCostUsd)}
        {@const cy = presenter.churnBandY(item.churnBand) + presenter.hashJitter(item.key, 22)}
        {@const r = presenter.churnRadius(item.locChurn)}
        {@const fill = presenter.itemColor(item, true)}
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
            <polygon
              points={`${cx},${cy - r - 1} ${cx + r + 1},${cy} ${cx},${cy + r + 1} ${cx - r - 1},${cy}`}
              {fill}
              stroke={SEMANTIC_COLORS.neg}
              stroke-width="1.4"
            >
              <title>
                {item.displayRef} ({item.workspaceKey}): {item.runCount} runs ({item.retryCount}
                retries) · {fmtCurrency(item.totalCostUsd)} · {item.defectsCaused} defect(s)
              </title>
            </polygon>
          {:else}
            <circle {cx} {cy} {r} {fill} fill-opacity="0.72" stroke={fill} stroke-width="1.2">
              <title>
                {item.displayRef} ({item.workspaceKey}): {item.runCount} runs ({item.retryCount}
                retries) · {fmtCurrency(item.totalCostUsd)}
              </title>
            </circle>
          {/if}
        </g>
      {/each}
    </svg>
  </div>
</div>
