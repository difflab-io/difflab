<!-- Cross-slice efficiency quadrant scatter comparing spend vs. merged PRs or LOC churn vs. defect rate. -->
<script lang="ts">
  import { goto } from '$app/navigation'
  import { fmtCompact, fmtCurrency, fmtInt, SEMANTIC_COLORS } from '$lib/metrics/view-models.js'
  import {
    EFFICIENCY_SCATTER_GEOMETRY,
    type MetricsAnalyticsPresenter,
  } from '$lib/metrics/presenter.svelte.js'
  import { metricsStyles } from '../styles.js'

  type Props = {
    presenter: MetricsAnalyticsPresenter
  }

  let { presenter }: Props = $props()

  const { width: SW, height: SH, margin: SM } = EFFICIENCY_SCATTER_GEOMETRY
</script>

{#if presenter.hasMultipleChildren}
  <div class={metricsStyles.chartCardPadded}>
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex items-center gap-2.5">
        <span class="text-xs font-semibold text-foreground">
          {presenter.childGroupLabel} Efficiency Quadrant
        </span>
        <span class="font-mono text-[10px] text-muted-foreground">
          Size = LOC churn · red ring = defect &gt; 10% · click dot to drill down
        </span>
      </div>
      <div class={metricsStyles.segmented}>
        <button
          type="button"
          class={presenter.scatterPreset === 'spend_prs'
            ? metricsStyles.segmentedItemActive
            : metricsStyles.segmentedItem}
          onclick={() => (presenter.scatterPreset = 'spend_prs')}
        >
          Spend × PRs
        </button>
        <button
          type="button"
          class={presenter.scatterPreset === 'loc_defect'
            ? metricsStyles.segmentedItemActive
            : metricsStyles.segmentedItem}
          onclick={() => (presenter.scatterPreset = 'loc_defect')}
        >
          LOC × Defect %
        </button>
      </div>
    </div>

    <svg viewBox={`0 0 ${SW} ${SH}`} class="h-72 w-full">
      {#if presenter.scatterPreset === 'spend_prs'}
        <rect
          x={SM.l}
          y={SM.t}
          width={Math.max(0, presenter.scatterMedPx - SM.l)}
          height={Math.max(0, presenter.scatterMedPy - SM.t)}
          fill={SEMANTIC_COLORS.pos}
          fill-opacity="0.045"
        />
        <rect
          x={presenter.scatterMedPx}
          y={presenter.scatterMedPy}
          width={Math.max(0, SW - SM.r - presenter.scatterMedPx)}
          height={Math.max(0, SH - SM.b - presenter.scatterMedPy)}
          fill={SEMANTIC_COLORS.neg}
          fill-opacity="0.045"
        />
        <text
          x={SM.l + 8}
          y={SM.t + 14}
          class="fill-emerald-600/80 font-mono text-[9px] dark:fill-emerald-400/80"
        >
          High output · Low spend
        </text>
        <text
          x={SW - SM.r - 8}
          y={SH - SM.b - 8}
          text-anchor="end"
          class="fill-rose-600/80 font-mono text-[9px] dark:fill-rose-400/80"
        >
          Costly · Low output
        </text>
      {:else}
        <rect
          x={SM.l}
          y={presenter.scatterMedPy}
          width={Math.max(0, SW - SM.r - SM.l)}
          height={Math.max(0, SH - SM.b - presenter.scatterMedPy)}
          fill={SEMANTIC_COLORS.pos}
          fill-opacity="0.035"
        />
        <text
          x={SW - SM.r - 8}
          y={SH - SM.b - 8}
          text-anchor="end"
          class="fill-emerald-600/80 font-mono text-[9px] dark:fill-emerald-400/80"
        >
          High volume · Low defects
        </text>
        <text
          x={SW - SM.r - 8}
          y={SM.t + 14}
          text-anchor="end"
          class="fill-rose-600/80 font-mono text-[9px] dark:fill-rose-400/80"
        >
          High churn · High defects
        </text>
      {/if}

      <line
        x1={presenter.scatterMedPx}
        x2={presenter.scatterMedPx}
        y1={SM.t}
        y2={SH - SM.b}
        stroke="currentColor"
        class="text-muted-foreground"
        stroke-dasharray="3 4"
        stroke-opacity="0.4"
      />
      <line
        x1={SM.l}
        x2={SW - SM.r}
        y1={presenter.scatterMedPy}
        y2={presenter.scatterMedPy}
        stroke="currentColor"
        class="text-muted-foreground"
        stroke-dasharray="3 4"
        stroke-opacity="0.4"
      />

      <line
        x1={SM.l}
        x2={SW - SM.r}
        y1={SH - SM.b}
        y2={SH - SM.b}
        stroke="currentColor"
        class="text-border"
        stroke-opacity="0.45"
      />

      <text x={SM.l} y={SH - 8} class="fill-muted-foreground/75 font-mono text-[9px]">
        {presenter.scatterPreset === 'spend_prs' ? '$0' : '0 LOC'}
      </text>
      <text
        x={SW - SM.r}
        y={SH - 8}
        text-anchor="end"
        class="fill-muted-foreground/75 font-mono text-[9px]"
      >
        {presenter.scatterPreset === 'spend_prs'
          ? fmtCurrency(presenter.scatterXMax)
          : `${fmtCompact(presenter.scatterXMax)} LOC`}
      </text>
      <text
        x={SM.l - 6}
        y={SM.t + 6}
        text-anchor="end"
        class="fill-muted-foreground/75 font-mono text-[9px]"
      >
        {presenter.scatterPreset === 'spend_prs'
          ? `${Math.round(presenter.scatterYMax)} PRs`
          : `${Math.round(presenter.scatterYMax)}%`}
      </text>

      {#each presenter.scatterItems as item (item.key)}
        {@const cx = presenter.scatterX(
          presenter.scatterPreset === 'spend_prs' ? item.costUsd : item.locChurn,
        )}
        {@const cy = presenter.scatterY(
          presenter.scatterPreset === 'spend_prs' ? item.prsMerged : item.defectRate * 100,
        )}
        {@const r = presenter.bubbleR(item.locChurn)}
        {@const isActive = !presenter.hoveredSeries || presenter.hoveredSeries === item.key}
        <g
          class="cursor-pointer"
          opacity={isActive ? 1 : 0.2}
          role="button"
          tabindex="0"
          aria-label={`Inspect ${item.label}`}
          onmouseenter={() => (presenter.hoveredSeries = item.key)}
          onmouseleave={() => (presenter.hoveredSeries = null)}
          onclick={() => {
            const href = presenter.childHref(item)
            if (href) void goto(href)
          }}
          onkeydown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              const href = presenter.childHref(item)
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
              {item.label}: {item.runs} runs · {item.prsMerged} PRs · {fmtCurrency(item.costUsd)} · +{fmtInt(
                item.linesAdded,
              )}/-{fmtInt(item.linesDeleted)} LOC · {(item.defectRate * 100).toFixed(1)}% defects
            </title>
          </circle>
          <text x={cx + r + 5} y={cy + 3} class="fill-foreground font-mono text-[10px] font-medium">
            {item.label}
          </text>
        </g>
      {/each}
    </svg>
  </div>
{/if}
