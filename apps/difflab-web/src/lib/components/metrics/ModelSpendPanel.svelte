<!-- Model spend donut breakdown (aggregate or small-multiples per slice) powered by TanStack Charts polar marks + extracted `ModelSpendTable`. -->
<script lang="ts">
  import { defineChart } from '@tanstack/charts'
  import { pie, polar, radialArc } from '@tanstack/charts/polar'
  import { Chart } from '@tanstack/charts/svelte'
  import {
    buildModelSpendBreakdown,
    fmtCompact,
    fmtCurrency,
    type EnrichedFlowRun,
    type SliceDimension,
  } from '$lib/metrics/view-models.js'
  import { CatalogBadgeIcon, ModelSpendTable } from './charts/index.js'
  import { DIFFLAB_CHART_THEME } from './charts/tanstack-theme.js'
  import { metricsStyles } from './styles.js'

  type Props = {
    runs: readonly EnrichedFlowRun[]
    sliceBy?: SliceDimension
    onSelectSlice?: (sliceKey: string) => void
  }

  type DonutSegment = {
    model: string
    color: string
    costUsd: number
    sharePct: number
  }

  let { runs, sliceBy = 'off', onSelectSlice }: Props = $props()

  let hoveredModel = $state<string | null>(null)

  const rows = $derived(buildModelSpendBreakdown(runs, sliceBy))
  const totalSpendUsd = $derived(rows.reduce((sum, r) => sum + r.costUsd, 0))
  const totalTokens = $derived(rows.reduce((sum, r) => sum + r.tokens, 0))
  const totalModelRuns = $derived(rows.reduce((sum, r) => sum + r.runs, 0))
  const hoveredRow = $derived(
    hoveredModel ? (rows.find((r) => r.model === hoveredModel) ?? null) : null,
  )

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

  const pricedRows = $derived<DonutSegment[]>(
    rows
      .filter((r) => r.costUsd > 0)
      .map((r) => ({
        model: r.model,
        color: r.color,
        costUsd: r.costUsd,
        sharePct: r.sharePct,
      })),
  )

  function buildDonutDefinition(
    segments: readonly DonutSegment[],
    activeModel: string | null,
    innerRatio: number,
  ) {
    const slices = pie(segments, {
      value: 'costUsd',
      gapAngle: segments.length > 1 ? 0.018 : 0,
    })
    return defineChart({
      theme: DIFFLAB_CHART_THEME,
      margin: 4,
      marks: [
        polar({
          scales: { angle: null, radius: null },
          marks: [
            radialArc(slices, {
              id: 'model-donut-arcs',
              startAngle: 'startAngle',
              endAngle: 'endAngle',
              key: 'model',
              innerRadius: ({ radius }) => radius * innerRatio,
              outerRadius: ({ radius }) => radius * 0.96,
              fill: (d) =>
                !activeModel || d.model === activeModel
                  ? d.color
                  : `color-mix(in srgb, ${d.color} 26%, transparent)`,
              fillOpacity: 0.95,
            }),
          ],
        }),
      ],
      scales: { x: null, y: null },
      focus: 'nearest',
      maxFocusDistance: 40,
    })
  }

  const aggregateDonutDefinition = $derived(buildDonutDefinition(pricedRows, hoveredModel, 0.72))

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
        const segments: DonutSegment[] = sortedModels.map((m) => ({
          model: m.model,
          color: m.color,
          costUsd: m.costUsd,
          sharePct: Math.min(100, (m.costUsd / total) * 100),
        }))
        return {
          key: slice.key,
          label: slice.label,
          color: slice.color,
          totalCostUsd: slice.totalCostUsd,
          segments,
          definition: buildDonutDefinition(segments, hoveredModel, 0.68),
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
      <!-- Aggregate view: Generous 200px TanStack polar donut + sortable paginated model table -->
      <div class="grid grid-cols-1 items-center gap-6 md:grid-cols-[260px_1fr]">
        <div class="flex flex-col items-center gap-3">
          <div class="relative size-50 shrink-0 cursor-pointer">
            <Chart
              definition={aggregateDonutDefinition}
              width={200}
              height={200}
              ariaLabel="Model spend share donut chart"
              onFocusChange={(point) => {
                hoveredModel = point ? (point.datum as DonutSegment).model : null
              }}
            />
            <div
              class="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center font-mono"
            >
              <span class="text-[18px] font-semibold leading-tight text-foreground tabular-nums">
                {hoveredRow ? fmtCurrency(hoveredRow.costUsd) : fmtCurrency(totalSpendUsd)}
              </span>
              <span class="text-[10px] text-muted-foreground tabular-nums">
                {hoveredRow
                  ? `${hoveredRow.sharePct.toFixed(1)}% share`
                  : `${rows.length} model${rows.length === 1 ? '' : 's'}`}
              </span>
            </div>
          </div>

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

        <ModelSpendTable {rows} {hoveredModel} onHoverModel={(model) => (hoveredModel = model)} />
      </div>
    {:else}
      <!-- Sliced view: Small-multiples TanStack polar donut per slice + sortable paginated model table -->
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
                  {#if sliceBy === 'harness' && slice.key !== 'unrecorded'}
                    <CatalogBadgeIcon kind="harness" slug={slice.key} size={13} />
                  {:else}
                    <span
                      class="inline-block size-2 shrink-0 rounded-full"
                      style={`background: ${slice.color}`}
                    ></span>
                  {/if}
                  <span class="truncate">{slice.label}</span>
                </button>
                <span class="shrink-0 font-mono text-[10px] text-muted-foreground tabular-nums">
                  {((slice.totalCostUsd / Math.max(0.0001, totalSpendUsd)) * 100).toFixed(0)}%
                </span>
              </div>

              <div class="flex items-center gap-3">
                <div class="relative size-24 shrink-0 cursor-pointer">
                  <Chart
                    definition={slice.definition}
                    width={96}
                    height={96}
                    ariaLabel={`${slice.label} model spend donut chart`}
                    onFocusChange={(point) => {
                      hoveredModel = point ? (point.datum as DonutSegment).model : null
                    }}
                  />
                  <div
                    class="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center font-mono"
                  >
                    <span
                      class="text-[11px] font-semibold leading-tight text-foreground tabular-nums"
                    >
                      {hoveredSeg
                        ? fmtCurrency(hoveredSeg.costUsd)
                        : fmtCurrency(slice.totalCostUsd)}
                    </span>
                    <span class="text-[8px] text-muted-foreground tabular-nums">
                      {hoveredSeg
                        ? `${hoveredSeg.sharePct.toFixed(0)}%`
                        : `${slice.segments.length} model${slice.segments.length === 1 ? '' : 's'}`}
                    </span>
                  </div>
                </div>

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
                        <CatalogBadgeIcon
                          kind="model"
                          slug={seg.model}
                          color={seg.color}
                          size={11}
                        />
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

        <div class="border-t border-border/60 pt-3">
          <ModelSpendTable {rows} {hoveredModel} onHoverModel={(model) => (hoveredModel = model)} />
        </div>
      </div>
    {/if}
  </div>
{/if}
