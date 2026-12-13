<script lang="ts">
  import {
    Pagination,
    PaginationItems,
    PaginationNext,
    PaginationPrevious,
  } from '@cloudvoyant/helical-svelte'
  import {
    buildModelSpendBreakdown,
    fmtCompact,
    fmtCurrency,
    type EnrichedFlowRun,
    type SliceDimension,
  } from '$lib/metrics/charts.js'
  import { metricsStyles } from './styles.js'

  type SortCol = 'model' | 'runs' | 'tokens' | 'costUsd' | 'avgCostPerRun' | 'sharePct'

  type Props = {
    runs: readonly EnrichedFlowRun[]
    sliceBy?: SliceDimension
    onSelectSlice?: (sliceKey: string) => void
  }

  const PAGE_SIZE = 7

  let { runs, sliceBy = 'off', onSelectSlice }: Props = $props()

  let hoveredModel = $state<string | null>(null)
  let sortCol = $state<SortCol>('costUsd')
  let sortDir = $state<'asc' | 'desc'>('desc')
  let page = $state(1)

  const rows = $derived(buildModelSpendBreakdown(runs, sliceBy))
  const totalSpendUsd = $derived(rows.reduce((sum, r) => sum + r.costUsd, 0))
  const totalTokens = $derived(rows.reduce((sum, r) => sum + r.tokens, 0))
  const totalModelRuns = $derived(rows.reduce((sum, r) => sum + r.runs, 0))
  const hoveredRow = $derived(
    hoveredModel ? (rows.find((r) => r.model === hoveredModel) ?? null) : null,
  )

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

  const totalPages = $derived(Math.max(1, Math.ceil(sortedRows.length / PAGE_SIZE)))
  const safePage = $derived(Math.min(Math.max(1, page), totalPages))
  const pageStart = $derived((safePage - 1) * PAGE_SIZE)
  const pagedRows = $derived(sortedRows.slice(pageStart, pageStart + PAGE_SIZE))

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

  const sliceLabel = $derived(
    sliceBy === 'workspace'
      ? 'workspace'
      : sliceBy === 'repo'
        ? 'repo'
        : sliceBy === 'flow'
          ? 'flow'
          : sliceBy === 'ownership'
            ? 'ownership'
            : sliceBy === 'harness'
              ? 'harness'
              : null,
  )

  // Donut/Pie geometry (aggregate — generous 200×200 canvas)
  const PIE_R = 78
  const PIE_CX = 100
  const PIE_CY = 100
  const PIE_CIRC = 2 * Math.PI * PIE_R

  // Small-multiple donut/pie geometry (per slice)
  const MINI_R = 36
  const MINI_CX = 48
  const MINI_CY = 48
  const MINI_CIRC = 2 * Math.PI * MINI_R

  const pieSegments = $derived.by(() => {
    const priced = rows.filter((r) => r.costUsd > 0)
    const total = Math.max(
      0.0001,
      priced.reduce((sum, r) => sum + r.costUsd, 0),
    )
    let accFrac = 0
    return priced.map((row) => {
      const frac = row.costUsd / total
      const dashLen = frac * PIE_CIRC
      const dashOffset = -accFrac * PIE_CIRC
      accFrac += frac
      return {
        model: row.model,
        color: row.color,
        costUsd: row.costUsd,
        sharePct: row.sharePct,
        dashLen,
        dashOffset,
      }
    })
  })

  // Per-slice donut pies (each slice shows its own model-spend distribution)
  const slicePies = $derived.by(() => {
    if (!sliceLabel) return []
    const sliceMap = new Map<
      string,
      {
        key: string
        label: string
        color: string
        totalCostUsd: number
        models: Array<{ model: string; color: string; costUsd: number }>
      }
    >()

    for (const row of rows) {
      for (const seg of row.bySlice) {
        if (seg.costUsd <= 0) continue
        let bucket = sliceMap.get(seg.key)
        if (!bucket) {
          bucket = {
            key: seg.key,
            label: seg.label,
            color: seg.color,
            totalCostUsd: 0,
            models: [],
          }
          sliceMap.set(seg.key, bucket)
        }
        bucket.totalCostUsd += seg.costUsd
        bucket.models.push({ model: row.model, color: row.color, costUsd: seg.costUsd })
      }
    }

    return [...sliceMap.values()]
      .sort((a, b) => b.totalCostUsd - a.totalCostUsd)
      .slice(0, 8)
      .map((slice) => {
        const sortedModels = [...slice.models].sort((a, b) => b.costUsd - a.costUsd)
        const total = Math.max(0.0001, slice.totalCostUsd)
        let accFrac = 0
        const segments = sortedModels.map((m) => {
          const frac = m.costUsd / total
          const dashLen = frac * MINI_CIRC
          const dashOffset = -accFrac * MINI_CIRC
          accFrac += frac
          return {
            model: m.model,
            color: m.color,
            costUsd: m.costUsd,
            sharePct: Math.min(100, frac * 100),
            dashLen,
            dashOffset,
          }
        })
        return {
          key: slice.key,
          label: slice.label,
          color: slice.color,
          totalCostUsd: slice.totalCostUsd,
          segments,
        }
      })
  })
</script>

{#if rows.length > 0}
  <div class={metricsStyles.chartCardPadded}>
    <div class="flex flex-wrap items-center justify-between gap-2">
      <span class="text-xs font-semibold text-foreground">Model Usage &amp; Spend</span>
      <span class={metricsStyles.chartSub}>
        {#if hoveredRow}
          {hoveredRow.model}: {fmtCurrency(hoveredRow.costUsd)} ({hoveredRow.sharePct.toFixed(1)}%)
        {:else if sliceLabel}
          Model spend per {sliceLabel} · hover a model to compare across slices
        {:else}
          Share of total spend · priced from model token rates
        {/if}
      </span>
    </div>

    {#if sliceBy === 'off' || sliceBy === 'model' || slicePies.length === 0}
      <!-- Aggregate view: Generous 200px donut + sortable paginated model table -->
      <div class="grid grid-cols-1 items-center gap-6 md:grid-cols-[260px_1fr]">
        <div class="flex flex-col items-center gap-3">
          <svg
            viewBox="0 0 200 200"
            class="size-50 shrink-0"
            role="img"
            aria-label="Model spend share pie chart"
          >
            <circle
              cx={PIE_CX}
              cy={PIE_CY}
              r={PIE_R}
              fill="none"
              stroke="currentColor"
              class="text-muted"
              stroke-width="22"
            />
            {#each pieSegments as seg (seg.model)}
              {@const dimmed = hoveredModel !== null && hoveredModel !== seg.model}
              <circle
                cx={PIE_CX}
                cy={PIE_CY}
                r={PIE_R}
                fill="none"
                stroke={seg.color}
                stroke-width={hoveredModel === seg.model ? 26 : 22}
                stroke-dasharray={`${Math.max(0.5, seg.dashLen - 1.2)} ${PIE_CIRC}`}
                stroke-dashoffset={seg.dashOffset}
                transform={`rotate(-90 ${PIE_CX} ${PIE_CY})`}
                opacity={dimmed ? 0.28 : 0.95}
                class="cursor-pointer transition-all"
                role="img"
                onmouseenter={() => (hoveredModel = seg.model)}
                onmouseleave={() => (hoveredModel = null)}
              >
                <title>{seg.model}: {fmtCurrency(seg.costUsd)} ({seg.sharePct.toFixed(1)}%)</title>
              </circle>
            {/each}
            <text
              x={PIE_CX}
              y={PIE_CY - 4}
              text-anchor="middle"
              class="fill-foreground font-mono text-[18px] font-semibold"
            >
              {hoveredRow ? fmtCurrency(hoveredRow.costUsd) : fmtCurrency(totalSpendUsd)}
            </text>
            <text
              x={PIE_CX}
              y={PIE_CY + 14}
              text-anchor="middle"
              class="fill-muted-foreground font-mono text-[10px]"
            >
              {hoveredRow
                ? `${hoveredRow.sharePct.toFixed(1)}% share`
                : `${rows.length} model${rows.length === 1 ? '' : 's'}`}
            </text>
          </svg>

          <div
            class="grid w-full grid-cols-3 divide-x divide-border/60 rounded-lg border border-border/50 bg-muted/20 py-1.5 text-center font-mono"
          >
            <div class="px-2">
              <div class="text-[9px] uppercase tracking-wider text-muted-foreground">Models</div>
              <div class="text-xs font-semibold tabular-nums text-foreground">{rows.length}</div>
            </div>
            <div class="px-2">
              <div class="text-[9px] uppercase tracking-wider text-muted-foreground">Tokens</div>
              <div class="text-xs font-semibold tabular-nums text-foreground">
                {totalTokens > 0 ? fmtCompact(totalTokens) : '—'}
              </div>
            </div>
            <div class="px-2">
              <div class="text-[9px] uppercase tracking-wider text-muted-foreground">$/Run</div>
              <div class="text-xs font-semibold tabular-nums text-sky-600 dark:text-sky-400">
                {totalModelRuns > 0 && totalSpendUsd > 0
                  ? fmtCurrency(totalSpendUsd / totalModelRuns)
                  : '—'}
              </div>
            </div>
          </div>
        </div>

        <div class="flex min-w-0 flex-col gap-2">
          <div class={metricsStyles.tableWrap}>
            <table class={metricsStyles.table}>
              <thead>
                <tr>
                  <th class={metricsStyles.thSortable} onclick={() => toggleSort('model')}>
                    Model{sortGlyph('model')}
                  </th>
                  <th
                    class={`${metricsStyles.thSortable} text-right`}
                    onclick={() => toggleSort('runs')}
                  >
                    Runs{sortGlyph('runs')}
                  </th>
                  <th
                    class={`${metricsStyles.thSortable} text-right`}
                    onclick={() => toggleSort('tokens')}
                  >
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
                    onmouseenter={() => (hoveredModel = m.model)}
                    onmouseleave={() => (hoveredModel = null)}
                  >
                    <td class={metricsStyles.td}>
                      <span class="inline-flex items-center gap-1.5">
                        <span
                          class="inline-block size-2 shrink-0 rounded-full"
                          style={`background: ${m.color}`}
                        ></span>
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

          {#if totalPages > 1}
            <div
              class="flex flex-wrap items-center justify-between gap-2 pt-1 font-mono text-[10px]"
            >
              <span class="text-muted-foreground tabular-nums">
                Showing {pageStart + 1}–{Math.min(pageStart + PAGE_SIZE, sortedRows.length)} of {sortedRows.length}
                models
              </span>
              <Pagination
                count={sortedRows.length}
                page={safePage}
                pageSize={PAGE_SIZE}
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
            </div>
          {/if}
        </div>
      </div>
    {:else}
      <!-- Sliced view: Small-multiples donut/pie chart per slice -->
      <div class="flex flex-col gap-4">
        <div
          class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
          aria-label={`Model spend pie charts by ${sliceLabel}`}
        >
          {#each slicePies as slice (slice.key)}
            {@const hoveredSeg = hoveredModel
              ? (slice.segments.find((s) => s.model === hoveredModel) ?? null)
              : null}
            <div
              class="flex flex-col gap-2 rounded-md border border-border/70 bg-background/40 p-3 transition-colors hover:border-border"
            >
              <div class="flex items-center justify-between gap-2">
                <button
                  type="button"
                  class="inline-flex min-w-0 items-center gap-1.5 text-left font-mono text-[11px] font-medium text-foreground hover:underline"
                  class:cursor-pointer={Boolean(onSelectSlice)}
                  onclick={() => onSelectSlice?.(slice.key)}
                >
                  <span
                    class="inline-block size-2 shrink-0 rounded-full"
                    style={`background: ${slice.color}`}
                  ></span>
                  <span class="truncate">{slice.label}</span>
                </button>
                <span class="shrink-0 font-mono text-[10px] text-muted-foreground tabular-nums">
                  {((slice.totalCostUsd / Math.max(0.0001, totalSpendUsd)) * 100).toFixed(0)}%
                </span>
              </div>

              <div class="flex items-center gap-3">
                <svg
                  viewBox="0 0 96 96"
                  class="size-24 shrink-0"
                  role="img"
                  aria-label={`${slice.label} model spend pie chart`}
                >
                  <circle
                    cx={MINI_CX}
                    cy={MINI_CY}
                    r={MINI_R}
                    fill="none"
                    stroke="currentColor"
                    class="text-muted"
                    stroke-width="13"
                  />
                  {#each slice.segments as seg (seg.model)}
                    {@const dimmed = hoveredModel !== null && hoveredModel !== seg.model}
                    <circle
                      cx={MINI_CX}
                      cy={MINI_CY}
                      r={MINI_R}
                      fill="none"
                      stroke={seg.color}
                      stroke-width={hoveredModel === seg.model ? 15.5 : 13}
                      stroke-dasharray={`${Math.max(0.5, seg.dashLen - (slice.segments.length > 1 ? 0.8 : 0))} ${MINI_CIRC}`}
                      stroke-dashoffset={seg.dashOffset}
                      transform={`rotate(-90 ${MINI_CX} ${MINI_CY})`}
                      opacity={dimmed ? 0.22 : 0.95}
                      class="cursor-pointer transition-all"
                      role="img"
                      onmouseenter={() => (hoveredModel = seg.model)}
                      onmouseleave={() => (hoveredModel = null)}
                    >
                      <title
                        >{slice.label} · {seg.model}: {fmtCurrency(seg.costUsd)} ({seg.sharePct.toFixed(
                          1,
                        )}%)</title
                      >
                    </circle>
                  {/each}
                  <text
                    x={MINI_CX}
                    y={MINI_CY - 1}
                    text-anchor="middle"
                    class="fill-foreground font-mono text-[11px] font-semibold"
                  >
                    {hoveredSeg ? fmtCurrency(hoveredSeg.costUsd) : fmtCurrency(slice.totalCostUsd)}
                  </text>
                  <text
                    x={MINI_CX}
                    y={MINI_CY + 10}
                    text-anchor="middle"
                    class="fill-muted-foreground font-mono text-[8px]"
                  >
                    {hoveredSeg
                      ? `${hoveredSeg.sharePct.toFixed(0)}%`
                      : `${slice.segments.length} model${slice.segments.length === 1 ? '' : 's'}`}
                  </text>
                </svg>

                <div class="flex min-w-0 flex-1 flex-col gap-1 font-mono text-[10px]">
                  {#each slice.segments.slice(0, 4) as seg (seg.model)}
                    {@const dimmed = hoveredModel !== null && hoveredModel !== seg.model}
                    <button
                      type="button"
                      class="flex w-full cursor-pointer items-center justify-between gap-1.5 text-left transition-opacity"
                      style={`opacity: ${dimmed ? 0.3 : 1}`}
                      onmouseenter={() => (hoveredModel = seg.model)}
                      onmouseleave={() => (hoveredModel = null)}
                    >
                      <span class="inline-flex min-w-0 items-center gap-1">
                        <span
                          class="inline-block size-1.5 shrink-0 rounded-full"
                          style={`background: ${seg.color}`}
                        ></span>
                        <span class="truncate text-foreground">{seg.model}</span>
                      </span>
                      <span class="shrink-0 text-muted-foreground tabular-nums">
                        {seg.sharePct.toFixed(0)}%
                      </span>
                    </button>
                  {/each}
                  {#if slice.segments.length > 4}
                    <span class="text-[9px] text-muted-foreground">
                      +{slice.segments.length - 4} more
                    </span>
                  {/if}
                </div>
              </div>
            </div>
          {/each}
        </div>

        <!-- Shared interactive model legend -->
        <div
          class="flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-2.5 font-mono text-[10px]"
        >
          <span class="mr-1 uppercase tracking-wider text-muted-foreground">Models:</span>
          {#each rows.filter((r) => r.costUsd > 0) as m (m.model)}
            {@const dimmed = hoveredModel !== null && hoveredModel !== m.model}
            <button
              type="button"
              class={metricsStyles.legendChip}
              style={`opacity: ${dimmed ? 0.3 : 1}`}
              onmouseenter={() => (hoveredModel = m.model)}
              onmouseleave={() => (hoveredModel = null)}
            >
              <span
                class="inline-block size-2 shrink-0 rounded-full"
                style={`background: ${m.color}`}
              ></span>
              <span class="text-foreground">{m.model}</span>
              <span class="text-muted-foreground">{fmtCurrency(m.costUsd)}</span>
            </button>
          {/each}
        </div>
      </div>
    {/if}
  </div>
{/if}
