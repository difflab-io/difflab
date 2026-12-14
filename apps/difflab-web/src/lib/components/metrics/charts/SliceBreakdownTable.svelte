<!-- Sortable breakdown table summarizing runs, success rate, spend, $/PR, labor saved, defects, and LOC per slice with TanStack sparklines. -->
<script lang="ts">
  import { defineChart, lineY } from '@tanstack/charts'
  import { scaleLinear } from '@tanstack/charts/scales/linear'
  import { Chart } from '@tanstack/charts/svelte'
  import { computeDiffBlocks, fmtCompact, fmtCurrency } from '$lib/metrics/view-models.js'
  import type { MetricsAnalyticsPresenter } from '$lib/metrics/presenter.svelte.js'
  import { metricsStyles } from '../styles.js'
  import CatalogBadgeIcon from './CatalogBadgeIcon.svelte'
  import { DIFFLAB_CHART_THEME } from './tanstack-theme.js'

  type Props = {
    presenter: MetricsAnalyticsPresenter
  }

  let { presenter }: Props = $props()

  function buildSparklineDefinition(values: readonly number[], color: string) {
    const maxVal = Math.max(1, ...values)
    const rows = values.map((v, i) => ({ x: i, y: v }))
    return defineChart({
      theme: DIFFLAB_CHART_THEME,
      guides: false,
      margin: 1,
      pointer: false,
      keyboard: false,
      marks: [
        lineY(rows, {
          id: 'sparkline',
          x: 'x',
          y: 'y',
          stroke: color,
          strokeWidth: 1.25,
          lineCap: 'round',
          lineJoin: 'round',
        }),
      ],
      scales: {
        x: {
          scale: scaleLinear().domain([0, Math.max(1, rows.length - 1)]),
          axis: false,
          grid: false,
        },
        y: { scale: scaleLinear().domain([0, maxVal]), axis: false, grid: false },
      },
    })
  }
</script>

{#if presenter.hasMultipleChildren}
  <div class={metricsStyles.panel}>
    <div class={metricsStyles.panelHeader}>
      <span class={metricsStyles.panelTitle}>{presenter.childGroupLabel} Breakdown</span>
      <span class="font-mono text-[10px] text-muted-foreground">
        Hover row to highlight charts · click to drill down
      </span>
    </div>
    <div class={metricsStyles.tableWrap}>
      <table class={metricsStyles.table}>
        <thead>
          <tr>
            <th class={metricsStyles.th}>{presenter.childGroupLabel}</th>
            <th
              class={`${metricsStyles.thSortable} text-right`}
              onclick={() => presenter.toggleSort('runs')}
            >
              Flows {presenter.sortCol === 'runs' ? (presenter.sortDir === 'desc' ? '↓' : '↑') : ''}
            </th>
            <th class={`${metricsStyles.th} text-right`}>Success</th>
            <th
              class={`${metricsStyles.thSortable} text-right`}
              onclick={() => presenter.toggleSort('spend')}
            >
              Spend {presenter.sortCol === 'spend'
                ? presenter.sortDir === 'desc'
                  ? '↓'
                  : '↑'
                : ''}
            </th>
            <th class={`${metricsStyles.th} text-right`}>$/PR</th>
            <th
              class={`${metricsStyles.thSortable} text-right`}
              onclick={() => presenter.toggleSort('saved')}
            >
              Saved {presenter.sortCol === 'saved'
                ? presenter.sortDir === 'desc'
                  ? '↓'
                  : '↑'
                : ''}
            </th>
            <th
              class={`${metricsStyles.thSortable} text-right`}
              onclick={() => presenter.toggleSort('prs')}
            >
              PRs {presenter.sortCol === 'prs' ? (presenter.sortDir === 'desc' ? '↓' : '↑') : ''}
            </th>
            <th
              class={`${metricsStyles.thSortable} text-right`}
              onclick={() => presenter.toggleSort('defect')}
            >
              Defect % {presenter.sortCol === 'defect'
                ? presenter.sortDir === 'desc'
                  ? '↓'
                  : '↑'
                : ''}
            </th>
            <th
              class={`${metricsStyles.thSortable} text-right`}
              onclick={() => presenter.toggleSort('loc')}
            >
              LOC diffstat {presenter.sortCol === 'loc'
                ? presenter.sortDir === 'desc'
                  ? '↓'
                  : '↑'
                : ''}
            </th>
          </tr>
        </thead>
        <tbody>
          {#each presenter.sortedChildren as child (child.key)}
            {@const href = presenter.childHref(child)}
            {@const diff = computeDiffBlocks(child.linesAdded, child.linesDeleted, 5)}
            <tr
              class="transition-colors hover:bg-muted/40"
              style={`opacity: ${presenter.hoveredSeries && presenter.hoveredSeries !== child.key ? 0.4 : 1}`}
              onmouseenter={() => (presenter.hoveredSeries = child.key)}
              onmouseleave={() => (presenter.hoveredSeries = null)}
            >
              <td class={metricsStyles.td}>
                <div class="flex items-center gap-2">
                  {#if presenter.childGroupBy === 'harness' && !child.isOther && child.key !== 'unrecorded'}
                    <CatalogBadgeIcon kind="harness" slug={child.key} size={15} />
                  {:else if presenter.childGroupBy === 'model' && !child.isOther && child.key !== 'unrecorded'}
                    <CatalogBadgeIcon kind="model" slug={child.key} color={child.color} size={15} />
                  {:else}
                    <span
                      class="inline-block size-2 shrink-0 rounded-full"
                      style={`background: ${child.color}`}
                    ></span>
                  {/if}
                  {#if href}
                    <a {href} class="font-medium underline-offset-2 hover:underline">
                      {child.label}
                    </a>
                  {:else}
                    <span class="text-muted-foreground">{child.label}</span>
                  {/if}
                </div>
              </td>
              <td class={`${metricsStyles.td} text-right`}>
                <div class="inline-flex items-center gap-2">
                  {#if child.sparkRuns.length > 1}
                    <div class="h-3.5 w-[42px] shrink-0" aria-hidden="true">
                      <Chart
                        definition={buildSparklineDefinition(child.sparkRuns, child.color)}
                        width={42}
                        height={14}
                        ariaLabel={`${child.label} runs trend`}
                      />
                    </div>
                  {/if}
                  <span>{child.runs}</span>
                </div>
              </td>
              <td
                class={`${metricsStyles.td} text-right ${child.successRate >= 0.9 ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}
              >
                {(child.successRate * 100).toFixed(0)}%
              </td>
              <td class={`${metricsStyles.td} text-right`}>
                {child.costUsd > 0 ? fmtCurrency(child.costUsd) : '—'}
              </td>
              <td class={`${metricsStyles.tdMuted} text-right`}>
                {child.costPerPr !== null ? fmtCurrency(child.costPerPr) : '—'}
              </td>
              <td class={`${metricsStyles.td} text-right text-emerald-600 dark:text-emerald-400`}>
                {child.laborSavedHours}h
              </td>
              <td class={`${metricsStyles.td} text-right`}>{child.prsMerged}</td>
              <td
                class={`${metricsStyles.td} text-right ${child.defectRate > 0.1 ? 'text-rose-600 dark:text-rose-400' : child.defectRate > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-muted-foreground'}`}
              >
                {child.prsMerged > 0 ? `${(child.defectRate * 100).toFixed(1)}%` : '—'}
              </td>
              <td class={`${metricsStyles.td} text-right`}>
                {#if child.locChurn > 0}
                  <div class="inline-flex items-center gap-1.5">
                    <span class={metricsStyles.diffAdd}>+{fmtCompact(child.linesAdded)}</span>
                    <span class={metricsStyles.diffDel}>-{fmtCompact(child.linesDeleted)}</span>
                    <span class={metricsStyles.diffBlocks} aria-hidden="true">
                      {#each Array(diff.green) as _, i (`dg-${i}`)}
                        <span class={metricsStyles.diffBlockAdd}></span>
                      {/each}
                      {#each Array(diff.red) as _, i (`dr-${i}`)}
                        <span class={metricsStyles.diffBlockDel}></span>
                      {/each}
                    </span>
                  </div>
                {:else}
                  <span class="text-muted-foreground">—</span>
                {/if}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  </div>
{/if}
