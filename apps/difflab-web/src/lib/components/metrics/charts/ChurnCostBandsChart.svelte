<!-- Run-count band plot comparing work-item retry churn and defect badges against LLM spend via TanStack Charts. -->
<script lang="ts">
  import { defineChart, dot, ruleY } from '@tanstack/charts'
  import { decorative } from '@tanstack/charts/mark/decorative'
  import { scaleLinear } from '@tanstack/charts/scales/linear'
  import { scaleOrdinal } from '@tanstack/charts/scales/ordinal'
  import { Chart } from '@tanstack/charts/svelte'
  import {
    fmtCurrency,
    SEMANTIC_COLORS,
    type WorkItem,
    type WorkItemChurnBand,
  } from '$lib/metrics/view-models.js'
  import {
    WORK_ITEM_CHURN_BANDS,
    type MetricsWorkChartsPresenter,
  } from '$lib/metrics/presenter.svelte.js'
  import { metricsStyles } from '../styles.js'
  import { DIFFLAB_CHART_THEME, toCostLog } from './tanstack-theme.js'

  type Props = {
    presenter: MetricsWorkChartsPresenter
    onSelectItem: (item: WorkItem) => void
  }

  type ChurnRow = {
    key: string
    xLog: number
    yPos: number
    r: number
    color: string
    hasDefect: boolean
    item: WorkItem
  }

  const BAND_Y_INDEX: Readonly<Record<WorkItemChurnBand, number>> = {
    '1': 0,
    '2-3': 1,
    '4-5': 2,
    '6+': 3,
  }
  const BAND_LABELS: Readonly<Record<number, string>> = {
    0: '1 run',
    1: '2–3 runs',
    2: '4–5 runs',
    3: '6+ runs',
  }

  let { presenter, onSelectItem }: Props = $props()

  const rows = $derived<ChurnRow[]>(
    presenter.workItems.map((item) => {
      const col = presenter.itemColor(item, true)
      const dimmed = presenter.itemDimmed(item)
      const baseBandY = BAND_Y_INDEX[item.churnBand]
      return {
        key: item.key,
        xLog: toCostLog(item.totalCostUsd),
        yPos: baseBandY + presenter.hashJitter(item.key, 0.3),
        r: presenter.churnRadius(item.locChurn),
        color: dimmed ? `color-mix(in srgb, ${col} 18%, transparent)` : col,
        hasDefect: item.defectsCaused > 0,
        item,
      }
    }),
  )

  const definition = $derived.by(() => {
    const maxLog = Math.max(1, toCostLog(presenter.maxCost))
    const tickLogValues = presenter.stripTicks.map((t) => toCostLog(t))
    const colorScale = scaleOrdinal<string, string>()
      .domain(rows.map((r) => r.key))
      .range(rows.map((r) => r.color))

    const defectRows = rows.filter((r) => r.hasDefect)

    return defineChart({
      theme: DIFFLAB_CHART_THEME,
      margin: { top: 14, right: 18, bottom: 26, left: 62 },
      color: { scale: colorScale },
      marks: [
        ruleY([0, 1, 2, 3], {
          id: 'churn-band-rules',
          stroke: 'var(--border)',
          strokeOpacity: 0.45,
          strokeWidth: 1,
        }),
        ...(defectRows.length > 0
          ? [
              decorative(
                dot(defectRows, {
                  id: 'churn-defect-rings',
                  x: 'xLog',
                  y: 'yPos',
                  r: (d) => d.r + 2.2,
                  fill: 'none',
                  stroke: SEMANTIC_COLORS.neg,
                  strokeWidth: 1.5,
                }),
              ),
            ]
          : []),
        dot(rows, {
          id: 'churn-dots',
          x: 'xLog',
          y: 'yPos',
          key: 'key',
          color: 'key',
          r: 'r',
          fillOpacity: 0.75,
          strokeWidth: 1.2,
        }),
      ],
      scales: {
        x: {
          scale: scaleLinear().domain([0, maxLog]),
          grid: {
            stroke: 'var(--border)',
            strokeOpacity: 0.4,
            strokeDasharray: '2 4',
          },
          axis: {
            line: false,
            ticks: {
              values: tickLogValues,
              line: false,
              padding: 6,
              format: (v) => fmtCurrency(Math.max(0, Math.pow(10, Number(v)) - 1)),
            },
            tickLabels: { fontSize: 9, opacity: 0.8 },
          },
        },
        y: {
          scale: scaleLinear().domain([-0.5, 3.5]),
          grid: false,
          axis: {
            line: false,
            ticks: {
              values: [0, 1, 2, 3],
              line: false,
              padding: 6,
              format: (v) => BAND_LABELS[Number(v)] ?? '',
            },
            tickLabels: { fontSize: 9.5, opacity: 0.8 },
          },
        },
      },
      focus: 'nearest',
      maxFocusDistance: 24,
    })
  })
</script>

<div class={metricsStyles.chartCardPadded}>
  <div class="flex flex-wrap items-center justify-between gap-2">
    <span class="text-xs font-semibold text-foreground">Work-Item Churn vs. Cost</span>
    <div class="flex items-center gap-1.5">
      <span class={metricsStyles.chartSub}>
        {#if presenter.selectedBand}
          Filtering {presenter.selectedBand} runs
        {:else}
          {presenter.sliceBy === 'off' ? 'Amber = retries' : `Colored by ${presenter.sliceBy}`} · red
          ring = defect
        {/if}
      </span>
      <div class={metricsStyles.segmented}>
        {#each WORK_ITEM_CHURN_BANDS as band (band.id)}
          <button
            type="button"
            class={presenter.selectedBand === band.id
              ? metricsStyles.segmentedItemActive
              : metricsStyles.segmentedItem}
            onclick={() =>
              (presenter.selectedBand = presenter.selectedBand === band.id ? null : band.id)}
          >
            {band.id}
          </button>
        {/each}
      </div>
    </div>
  </div>

  <div class="h-52 w-full min-w-0 cursor-pointer font-mono">
    <Chart
      {definition}
      height={208}
      initialWidth={440}
      ariaLabel="Work-item churn run bands versus spend"
      onFocusChange={(point) => {
        if (!point) {
          presenter.handleLeave()
          return
        }
        presenter.handleEnter((point.datum as ChurnRow).item)
      }}
      onSelect={(point) => {
        if (!point) return
        onSelectItem((point.datum as ChurnRow).item)
      }}
    />
  </div>
</div>
