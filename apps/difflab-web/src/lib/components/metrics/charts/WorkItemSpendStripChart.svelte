<!-- Log-scaled strip plot showing per-work-item spend distribution with P50, P90, and outlier flags via TanStack Charts. -->
<script lang="ts">
  import { defineChart, dot, ruleX, text, tickX } from '@tanstack/charts'
  import { decorative } from '@tanstack/charts/mark/decorative'
  import { scaleLinear } from '@tanstack/charts/scales/linear'
  import { scaleOrdinal } from '@tanstack/charts/scales/ordinal'
  import { Chart } from '@tanstack/charts/svelte'
  import {
    fmtCompact,
    fmtCurrency,
    SEMANTIC_COLORS,
    type WorkItem,
  } from '$lib/metrics/view-models.js'
  import type { MetricsWorkChartsPresenter } from '$lib/metrics/presenter.svelte.js'
  import { metricsStyles } from '../styles.js'
  import { DIFFLAB_CHART_THEME, toCostLog } from './tanstack-theme.js'

  type Props = {
    presenter: MetricsWorkChartsPresenter
    onSelectItem: (item: WorkItem) => void
  }

  type StripRow = {
    key: string
    xLog: number
    y: number
    color: string
    isOutlier: boolean
    item: WorkItem
  }

  let { presenter, onSelectItem }: Props = $props()

  const rows = $derived<StripRow[]>(
    presenter.workItems.map((item) => {
      const col = presenter.itemColor(item)
      const dimmed = presenter.itemDimmed(item)
      return {
        key: item.key,
        xLog: toCostLog(item.totalCostUsd),
        y: presenter.hashJitter(item.key, 0.72),
        color: dimmed ? `color-mix(in srgb, ${col} 18%, transparent)` : col,
        isOutlier: item.isOutlier,
        item,
      }
    }),
  )

  const definition = $derived.by(() => {
    const maxLog = Math.max(1, toCostLog(presenter.maxCost))
    const tickLogValues = presenter.stripTicks.map((t) => toCostLog(t))
    const normalRows = rows.filter((r) => !r.isOutlier)
    const outlierRows = rows.filter((r) => r.isOutlier)

    const colorScale = scaleOrdinal<string, string>()
      .domain(rows.map((r) => r.key))
      .range(rows.map((r) => r.color))

    const p50Log = presenter.summary.p50CostUsd > 0 ? toCostLog(presenter.summary.p50CostUsd) : null
    const p90Log = presenter.summary.p90CostUsd > 0 ? toCostLog(presenter.summary.p90CostUsd) : null
    const outLog =
      presenter.summary.outlierThresholdUsd > 0
        ? toCostLog(presenter.summary.outlierThresholdUsd)
        : null

    return defineChart({
      theme: DIFFLAB_CHART_THEME,
      margin: { top: 18, right: 20, bottom: 22, left: 20 },
      color: { scale: colorScale },
      marks: [
        ...(p50Log !== null
          ? [
              ruleX([p50Log], {
                id: 'strip-p50-rule',
                stroke: 'var(--muted-foreground)',
                strokeWidth: 1.25,
                strokeOpacity: 0.85,
              }),
              decorative(
                text([{ x: p50Log, y: 1.05, label: 'P50' }], {
                  id: 'strip-p50-label',
                  x: 'x',
                  y: 'y',
                  text: 'label',
                  fill: 'var(--muted-foreground)',
                  fontSize: 8.5,
                  anchor: 'middle',
                }),
              ),
            ]
          : []),
        ...(p90Log !== null
          ? [
              ruleX([p90Log], {
                id: 'strip-p90-rule',
                stroke: SEMANTIC_COLORS.warn,
                strokeWidth: 1.25,
                strokeDasharray: '3 2',
              }),
              decorative(
                text([{ x: p90Log, y: 1.05, label: 'P90' }], {
                  id: 'strip-p90-label',
                  x: 'x',
                  y: 'y',
                  text: 'label',
                  fill: SEMANTIC_COLORS.warn,
                  fontSize: 8.5,
                  anchor: 'middle',
                }),
              ),
            ]
          : []),
        ...(outLog !== null
          ? [
              ruleX([outLog], {
                id: 'strip-out-rule',
                stroke: SEMANTIC_COLORS.neg,
                strokeWidth: 1.25,
                strokeDasharray: '2 2',
              }),
            ]
          : []),
        tickX(normalRows, {
          id: 'strip-normal-ticks',
          x: 'xLog',
          y: 'y',
          key: 'key',
          stroke: (d) => d.color,
          strokeWidth: 2,
          length: 12,
        }),
        ...(outlierRows.length > 0
          ? [
              dot(outlierRows, {
                id: 'strip-outliers',
                x: 'xLog',
                y: 'y',
                key: 'key',
                color: 'key',
                r: 5,
                stroke: SEMANTIC_COLORS.neg,
                strokeWidth: 1.6,
              }),
            ]
          : []),
      ],
      scales: {
        x: {
          scale: scaleLinear().domain([0, maxLog]),
          grid: {
            stroke: 'var(--border)',
            strokeOpacity: 0.45,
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
          scale: scaleLinear().domain([-1.05, 1.15]),
          axis: false,
          grid: false,
        },
      },
      focus: 'nearest',
      maxFocusDistance: 24,
    })
  })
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

  <div class="h-24 w-full min-w-0 cursor-pointer font-mono">
    <Chart
      {definition}
      height={96}
      initialWidth={720}
      ariaLabel="Work-item spend distribution and outliers"
      onFocusChange={(point) => {
        if (!point) {
          presenter.handleLeave()
          return
        }
        presenter.handleEnter((point.datum as StripRow).item)
      }}
      onSelect={(point) => {
        if (!point) return
        onSelectItem((point.datum as StripRow).item)
      }}
    />
  </div>
</div>
