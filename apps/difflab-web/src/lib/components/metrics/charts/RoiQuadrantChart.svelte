<!-- Work-item ROI quadrant scatter plotting total LLM spend against net or churn LOC via TanStack Charts. -->
<script lang="ts">
  import { defineChart, dot, rect, ruleX, ruleY, text } from '@tanstack/charts'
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

  type RoiRow = {
    key: string
    xLog: number
    y: number
    r: number
    color: string
    hasDefect: boolean
    isOutlier: boolean
    shortLabel: string
    item: WorkItem
  }

  let { presenter, onSelectItem }: Props = $props()

  const rows = $derived<RoiRow[]>(
    presenter.workItems.map((item) => {
      const col = presenter.itemColor(item)
      const dimmed = presenter.itemDimmed(item)
      return {
        key: item.key,
        xLog: toCostLog(item.totalCostUsd),
        y: presenter.roiLocVal(item),
        r: presenter.roiRadius(item.runCount),
        color: dimmed ? `color-mix(in srgb, ${col} 18%, transparent)` : col,
        hasDefect: item.defectsCaused > 0,
        isOutlier: item.isOutlier,
        shortLabel: item.displayRef.slice(0, 12),
        item,
      }
    }),
  )

  const definition = $derived.by(() => {
    const maxLog = Math.max(1, toCostLog(presenter.maxCost))
    const { min: yMin, max: yMax } = presenter.roiLocBounds
    const p75Log = toCostLog(presenter.summary.p75CostUsd)
    const p25Loc = presenter.summary.p25Loc
    const tickLogValues = presenter.stripTicks.map((t) => toCostLog(t))
    const yTicks = [yMin, 0, yMax / 2, yMax].filter((v, i, arr) => arr.indexOf(v) === i)

    const colorScale = scaleOrdinal<string, string>()
      .domain(rows.map((r) => r.key))
      .range(rows.map((r) => r.color))

    const defectRows = rows.filter((r) => r.hasDefect)
    const outlierRows = rows.filter((r) => r.isOutlier).slice(0, 4)

    return defineChart({
      theme: DIFFLAB_CHART_THEME,
      margin: { top: 14, right: 18, bottom: 26, left: 48 },
      color: { scale: colorScale },
      marks: [
        decorative(
          rect([{ x1: p75Log, x2: maxLog, y1: yMin, y2: p25Loc }], {
            id: 'roi-money-pit',
            x1: 'x1',
            x2: 'x2',
            y1: 'y1',
            y2: 'y2',
            fill: SEMANTIC_COLORS.neg,
            fillOpacity: 0.06,
          }),
        ),
        decorative(
          text([{ x: maxLog * 0.02, y: yMax * 0.92, label: 'HIGH LEVERAGE' }], {
            id: 'roi-label-good',
            x: 'x',
            y: 'y',
            text: 'label',
            fill: SEMANTIC_COLORS.pos,
            fontSize: 8,
            anchor: 'start',
          }),
        ),
        decorative(
          text(
            [
              {
                x: maxLog * 0.98,
                y: yMin + (yMax - yMin) * 0.06,
                label: 'MONEY PIT (HIGH $, LOW LOC)',
              },
            ],
            {
              id: 'roi-label-bad',
              x: 'x',
              y: 'y',
              text: 'label',
              fill: SEMANTIC_COLORS.neg,
              fontSize: 8,
              anchor: 'end',
            },
          ),
        ),
        ruleX([p75Log], {
          id: 'roi-p75-rule',
          stroke: 'var(--muted-foreground)',
          strokeOpacity: 0.5,
          strokeDasharray: '3 3',
        }),
        ruleY([p25Loc], {
          id: 'roi-p25-rule',
          stroke: 'var(--muted-foreground)',
          strokeOpacity: 0.5,
          strokeDasharray: '3 3',
        }),
        ...(defectRows.length > 0
          ? [
              decorative(
                dot(defectRows, {
                  id: 'roi-defect-rings',
                  x: 'xLog',
                  y: 'y',
                  r: (d) => d.r + 2.5,
                  fill: 'none',
                  stroke: SEMANTIC_COLORS.neg,
                  strokeWidth: 1.3,
                  strokeOpacity: 0.85,
                }),
              ),
            ]
          : []),
        dot(rows, {
          id: 'roi-bubbles',
          x: 'xLog',
          y: 'y',
          key: 'key',
          color: 'key',
          r: 'r',
          fillOpacity: 0.72,
          strokeWidth: 1.2,
        }),
        ...(outlierRows.length > 0
          ? [
              decorative(
                text(outlierRows, {
                  id: 'roi-outlier-labels',
                  x: 'xLog',
                  y: 'y',
                  text: 'shortLabel',
                  fill: 'var(--foreground)',
                  fontSize: 8.5,
                  anchor: (d) => (d.xLog > maxLog * 0.78 ? 'end' : 'start'),
                  dx: (d) => (d.xLog > maxLog * 0.78 ? -(d.r + 4) : d.r + 4),
                  dy: 3,
                }),
              ),
            ]
          : []),
      ],
      scales: {
        x: {
          scale: scaleLinear().domain([0, maxLog]),
          grid: false,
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
          scale: scaleLinear().domain([yMin, yMax]),
          grid: {
            stroke: 'var(--border)',
            strokeOpacity: 0.4,
            strokeDasharray: '2 4',
          },
          axis: {
            line: false,
            ticks: {
              values: yTicks,
              line: false,
              padding: 5,
              format: (v) => fmtCompact(Number(v)),
            },
            tickLabels: { fontSize: 9, opacity: 0.8 },
          },
        },
      },
      focus: 'nearest',
      maxFocusDistance: 26,
    })
  })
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

  <div class="h-52 w-full min-w-0 cursor-pointer font-mono">
    <Chart
      {definition}
      height={208}
      initialWidth={440}
      ariaLabel="Work-item ROI quadrant plotting cost versus lines of code"
      onFocusChange={(point) => {
        if (!point) {
          presenter.handleLeave()
          return
        }
        presenter.handleEnter((point.datum as RoiRow).item)
      }}
      onSelect={(point) => {
        if (!point) return
        onSelectItem((point.datum as RoiRow).item)
      }}
    />
  </div>
</div>
