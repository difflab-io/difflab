<!-- Cross-slice efficiency quadrant scatter comparing spend vs. merged PRs or LOC churn vs. defect rate via TanStack Charts. -->
<script lang="ts">
  import { goto } from '$app/navigation'
  import { defineChart, dot, rect, ruleX, ruleY, text } from '@tanstack/charts'
  import { decorative } from '@tanstack/charts/mark/decorative'
  import { scaleLinear } from '@tanstack/charts/scales/linear'
  import { scaleOrdinal } from '@tanstack/charts/scales/ordinal'
  import { Chart } from '@tanstack/charts/svelte'
  import {
    fmtCompact,
    fmtCurrency,
    fmtInt,
    SEMANTIC_COLORS,
    type ChildSeriesSummary,
  } from '$lib/metrics/view-models.js'
  import type { MetricsAnalyticsPresenter } from '$lib/metrics/presenter.svelte.js'
  import { metricsStyles } from '../styles.js'
  import { DIFFLAB_CHART_THEME, HERO_BASELINE_STYLE } from './tanstack-theme.js'

  type Props = {
    presenter: MetricsAnalyticsPresenter
  }

  type ScatterRow = {
    key: string
    label: string
    x: number
    y: number
    r: number
    colorKey: string
    color: string
    hasHighDefect: boolean
    item: ChildSeriesSummary
  }

  let { presenter }: Props = $props()

  const rows = $derived<ScatterRow[]>(
    presenter.scatterItems.map((item) => {
      const active = !presenter.hoveredSeries || presenter.hoveredSeries === item.key
      return {
        key: item.key,
        label: item.label,
        x: presenter.scatterPreset === 'spend_prs' ? item.costUsd : item.locChurn,
        y: presenter.scatterPreset === 'spend_prs' ? item.prsMerged : item.defectRate * 100,
        r: presenter.bubbleR(item.locChurn),
        colorKey: item.key,
        color: active ? item.color : `color-mix(in srgb, ${item.color} 20%, transparent)`,
        hasHighDefect: item.defectRate > 0.1,
        item,
      }
    }),
  )

  const definition = $derived.by(() => {
    const xMax = Math.max(1, presenter.scatterXMax)
    const yMax = Math.max(1, presenter.scatterYMax)
    const medX = presenter.scatterMedX
    const medY = presenter.scatterMedY
    const isSpendPrs = presenter.scatterPreset === 'spend_prs'
    const defectRows = rows.filter((r) => r.hasHighDefect)

    const colorScale = scaleOrdinal<string, string>()
      .domain(rows.map((r) => r.colorKey))
      .range(rows.map((r) => r.color))

    const quadrantMarks = isSpendPrs
      ? [
          decorative(
            rect([{ x1: 0, x2: medX, y1: medY, y2: yMax }], {
              id: 'quad-good',
              x1: 'x1',
              x2: 'x2',
              y1: 'y1',
              y2: 'y2',
              fill: SEMANTIC_COLORS.pos,
              fillOpacity: 0.05,
            }),
          ),
          decorative(
            rect([{ x1: medX, x2: xMax, y1: 0, y2: medY }], {
              id: 'quad-bad',
              x1: 'x1',
              x2: 'x2',
              y1: 'y1',
              y2: 'y2',
              fill: SEMANTIC_COLORS.neg,
              fillOpacity: 0.05,
            }),
          ),
          decorative(
            text([{ x: xMax * 0.02, y: yMax * 0.94, label: 'High output · Low spend' }], {
              id: 'quad-label-good',
              x: 'x',
              y: 'y',
              text: 'label',
              fill: SEMANTIC_COLORS.pos,
              fontSize: 9,
              anchor: 'start',
            }),
          ),
          decorative(
            text([{ x: xMax * 0.98, y: yMax * 0.06, label: 'Costly · Low output' }], {
              id: 'quad-label-bad',
              x: 'x',
              y: 'y',
              text: 'label',
              fill: SEMANTIC_COLORS.neg,
              fontSize: 9,
              anchor: 'end',
            }),
          ),
        ]
      : [
          decorative(
            rect([{ x1: 0, x2: xMax, y1: 0, y2: medY }], {
              id: 'quad-low-defect',
              x1: 'x1',
              x2: 'x2',
              y1: 'y1',
              y2: 'y2',
              fill: SEMANTIC_COLORS.pos,
              fillOpacity: 0.04,
            }),
          ),
          decorative(
            text([{ x: xMax * 0.98, y: yMax * 0.06, label: 'High volume · Low defects' }], {
              id: 'quad-label-good',
              x: 'x',
              y: 'y',
              text: 'label',
              fill: SEMANTIC_COLORS.pos,
              fontSize: 9,
              anchor: 'end',
            }),
          ),
          decorative(
            text([{ x: xMax * 0.98, y: yMax * 0.94, label: 'High churn · High defects' }], {
              id: 'quad-label-bad',
              x: 'x',
              y: 'y',
              text: 'label',
              fill: SEMANTIC_COLORS.neg,
              fontSize: 9,
              anchor: 'end',
            }),
          ),
        ]

    return defineChart({
      theme: DIFFLAB_CHART_THEME,
      margin: { top: 20, right: 32, bottom: 28, left: 56 },
      color: { scale: colorScale },
      marks: [
        ...quadrantMarks,
        ruleX([medX], {
          id: 'scatter-med-x',
          stroke: 'var(--muted-foreground)',
          strokeOpacity: 0.4,
          strokeDasharray: '3 4',
        }),
        ruleY([medY], {
          id: 'scatter-med-y',
          stroke: 'var(--muted-foreground)',
          strokeOpacity: 0.4,
          strokeDasharray: '3 4',
        }),
        ...(defectRows.length > 0
          ? [
              decorative(
                dot(defectRows, {
                  id: 'scatter-defect-rings',
                  x: 'x',
                  y: 'y',
                  r: (d) => d.r + 3,
                  fill: 'none',
                  stroke: SEMANTIC_COLORS.neg,
                  strokeWidth: 1.5,
                  strokeOpacity: 0.85,
                }),
              ),
            ]
          : []),
        dot(rows, {
          id: 'scatter-bubbles',
          x: 'x',
          y: 'y',
          key: 'key',
          color: 'colorKey',
          r: 'r',
          fillOpacity: 0.75,
          strokeWidth: 1.5,
        }),
        decorative(
          text(rows, {
            id: 'scatter-labels',
            x: 'x',
            y: 'y',
            text: 'label',
            fill: 'var(--foreground)',
            fontSize: 10,
            fontWeight: 500,
            anchor: (d) => (d.x > xMax * 0.78 ? 'end' : 'start'),
            dx: (d) => (d.x > xMax * 0.78 ? -(d.r + 6) : d.r + 6),
            dy: 3,
          }),
        ),
      ],
      scales: {
        x: {
          scale: scaleLinear().domain([0, xMax]),
          grid: false,
          axis: {
            line: HERO_BASELINE_STYLE,
            ticks: {
              values: [0, xMax],
              line: false,
              padding: 8,
              format: (v) => (isSpendPrs ? fmtCurrency(Number(v)) : `${fmtCompact(Number(v))} LOC`),
            },
            tickLabels: {
              fontSize: 9,
              opacity: 0.75,
              anchor: (ctx) => (ctx.index === 0 ? 'start' : 'end'),
            },
          },
        },
        y: {
          scale: scaleLinear().domain([0, yMax]),
          grid: false,
          axis: {
            line: false,
            ticks: {
              values: [yMax],
              line: false,
              padding: 6,
              format: (v) =>
                isSpendPrs ? `${Math.round(Number(v))} PRs` : `${Math.round(Number(v))}%`,
            },
            tickLabels: { fontSize: 9, opacity: 0.75 },
          },
        },
      },
      focus: 'nearest',
      maxFocusDistance: 44,
    })
  })

  const hoveredItem = $derived(
    presenter.hoveredSeries
      ? (presenter.scatterItems.find((i) => i.key === presenter.hoveredSeries) ?? null)
      : null,
  )
</script>

{#if presenter.hasMultipleChildren}
  <div class={metricsStyles.chartCardPadded}>
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex items-center gap-2.5">
        <span class="text-xs font-semibold text-foreground">
          {presenter.childGroupLabel} Efficiency Quadrant
        </span>
        <span class="font-mono text-[10px] text-muted-foreground">
          {#if hoveredItem}
            {hoveredItem.label}: {hoveredItem.runs} runs · {hoveredItem.prsMerged} PRs · {fmtCurrency(
              hoveredItem.costUsd,
            )} · +{fmtInt(hoveredItem.linesAdded)}/-{fmtInt(hoveredItem.linesDeleted)} LOC · {(
              hoveredItem.defectRate * 100
            ).toFixed(1)}% defects
          {:else}
            Size = LOC churn · red ring = defect &gt; 10% · click dot to drill down
          {/if}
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

    <div class="h-72 w-full min-w-0 cursor-pointer font-mono">
      <Chart
        {definition}
        height={288}
        initialWidth={760}
        ariaLabel={`${presenter.childGroupLabel} efficiency quadrant`}
        onFocusChange={(point) => {
          presenter.hoveredSeries = point ? (point.datum as ScatterRow).key : null
        }}
        onSelect={(point) => {
          if (!point) return
          const href = presenter.childHref((point.datum as ScatterRow).item)
          if (href) void goto(href)
        }}
      />
    </div>
  </div>
{/if}
