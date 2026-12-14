<!-- Sortable, paginated table of per-model runs, tokens, spend, cost per run, and spend share. -->
<script lang="ts">
  import {
    Pagination,
    PaginationItems,
    PaginationNext,
    PaginationPrevious,
  } from '@cloudvoyant/helical-svelte'
  import { fmtCompact, fmtCurrency, type ModelSpendRow } from '$lib/metrics/view-models.js'
  import { metricsStyles } from '../styles.js'
  import CatalogBadgeIcon from './CatalogBadgeIcon.svelte'

  type SortCol = 'model' | 'runs' | 'tokens' | 'costUsd' | 'avgCostPerRun' | 'sharePct'

  type Props = {
    rows: readonly ModelSpendRow[]
    hoveredModel?: string | null
    onHoverModel?: (model: string | null) => void
    pageSize?: number
  }

  let { rows, hoveredModel = null, onHoverModel, pageSize = 7 }: Props = $props()

  let sortCol = $state<SortCol>('costUsd')
  let sortDir = $state<'asc' | 'desc'>('desc')
  let page = $state(1)

  const sortedRows = $derived.by(() => {
    const list = [...rows]
    const mul = sortDir === 'desc' ? -1 : 1
    list.sort((a, b) => {
      if (sortCol === 'model') return a.model.localeCompare(b.model) * mul
      const av =
        sortCol === 'runs'
          ? a.runs
          : sortCol === 'tokens'
            ? a.tokens
            : sortCol === 'costUsd'
              ? a.costUsd
              : sortCol === 'avgCostPerRun'
                ? (a.avgCostPerRun ?? -1)
                : a.sharePct
      const bv =
        sortCol === 'runs'
          ? b.runs
          : sortCol === 'tokens'
            ? b.tokens
            : sortCol === 'costUsd'
              ? b.costUsd
              : sortCol === 'avgCostPerRun'
                ? (b.avgCostPerRun ?? -1)
                : b.sharePct
      return (av - bv) * mul || b.costUsd - a.costUsd
    })
    return list
  })

  const totalPages = $derived(Math.max(1, Math.ceil(sortedRows.length / pageSize)))
  const safePage = $derived(Math.min(Math.max(1, page), totalPages))
  const pageStart = $derived((safePage - 1) * pageSize)
  const pagedRows = $derived(sortedRows.slice(pageStart, pageStart + pageSize))

  $effect(() => {
    if (page > totalPages) {
      page = 1
    }
  })

  function toggleSort(col: SortCol) {
    if (sortCol === col) {
      sortDir = sortDir === 'desc' ? 'asc' : 'desc'
    } else {
      sortCol = col
      sortDir = col === 'model' ? 'asc' : 'desc'
    }
    page = 1
  }

  function sortGlyph(col: SortCol): string {
    if (sortCol !== col) return ''
    return sortDir === 'desc' ? ' ↓' : ' ↑'
  }
</script>

<div class="flex min-w-0 flex-col gap-2">
  <div class={metricsStyles.tableWrap}>
    <table class={metricsStyles.table}>
      <thead>
        <tr>
          <th class={metricsStyles.thSortable} onclick={() => toggleSort('model')}>
            Model{sortGlyph('model')}
          </th>
          <th class={`${metricsStyles.thSortable} text-right`} onclick={() => toggleSort('runs')}>
            Runs{sortGlyph('runs')}
          </th>
          <th class={`${metricsStyles.thSortable} text-right`} onclick={() => toggleSort('tokens')}>
            Tokens{sortGlyph('tokens')}
          </th>
          <th
            class={`${metricsStyles.thSortable} text-right`}
            onclick={() => toggleSort('costUsd')}
          >
            Spend{sortGlyph('costUsd')}
          </th>
          <th
            class={`${metricsStyles.thSortable} text-right`}
            onclick={() => toggleSort('avgCostPerRun')}
          >
            $/Run{sortGlyph('avgCostPerRun')}
          </th>
          <th
            class={`${metricsStyles.thSortable} text-right`}
            onclick={() => toggleSort('sharePct')}
          >
            Share{sortGlyph('sharePct')}
          </th>
        </tr>
      </thead>
      <tbody>
        {#each pagedRows as m (m.model)}
          {@const dimmed = hoveredModel !== null && hoveredModel !== m.model}
          <tr
            class="transition-opacity hover:bg-muted/30"
            style={`opacity: ${dimmed ? 0.35 : 1}`}
            onmouseenter={() => onHoverModel?.(m.model)}
            onmouseleave={() => onHoverModel?.(null)}
          >
            <td class={metricsStyles.td}>
              <span class="inline-flex items-center gap-1.5">
                <CatalogBadgeIcon kind="model" slug={m.model} color={m.color} size={13} />
                <span class="truncate">{m.model}</span>
              </span>
            </td>
            <td class={`${metricsStyles.td} text-right`}>{m.runs}</td>
            <td class={`${metricsStyles.td} text-right`}>
              {m.tokens > 0 ? fmtCompact(m.tokens) : '—'}
            </td>
            <td class={`${metricsStyles.td} text-right text-sky-600 dark:text-sky-400`}>
              {m.costUsd > 0 ? fmtCurrency(m.costUsd) : '—'}
            </td>
            <td class={`${metricsStyles.tdMuted} text-right`}>
              {m.avgCostPerRun !== null ? fmtCurrency(m.avgCostPerRun) : '—'}
            </td>
            <td class={`${metricsStyles.tdMuted} text-right`}>
              {m.costUsd > 0 ? `${m.sharePct.toFixed(1)}%` : '—'}
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>

  <div class="flex flex-wrap items-center justify-between gap-2 pt-1 font-mono text-[10px]">
    <span class="text-muted-foreground tabular-nums">
      {#if totalPages > 1}
        Showing {pageStart + 1}–{Math.min(pageStart + pageSize, sortedRows.length)} of {sortedRows.length}
        models
      {:else}
        {sortedRows.length} model{sortedRows.length === 1 ? '' : 's'}
      {/if}
    </span>
    {#if totalPages > 1}
      <Pagination
        count={sortedRows.length}
        page={safePage}
        {pageSize}
        siblingCount={1}
        onPageChange={(details) => {
          page = details.page
        }}
        class="mx-0 w-auto justify-end gap-0.5 [&_button]:h-6 [&_button]:min-w-6 [&_button]:px-1.5 [&_button]:font-mono [&_button]:text-[10px] [&_svg]:size-3"
      >
        <PaginationPrevious aria-label="Previous models page">Prev</PaginationPrevious>
        <PaginationItems />
        <PaginationNext aria-label="Next models page">Next</PaginationNext>
      </Pagination>
    {/if}
  </div>
</div>
