<script lang="ts">
  import {
    buildModelSpendBreakdown,
    fmtCompact,
    fmtCurrency,
    type EnrichedFlowRun,
    type SliceDimension,
  } from './charts.js'
  import { metricsStyles } from './styles.js'

  type Props = {
    runs: readonly EnrichedFlowRun[]
    sliceBy?: SliceDimension
    onSelectSlice?: (sliceKey: string) => void
  }

  let { runs, sliceBy = 'off', onSelectSlice }: Props = $props()

  let hoveredModel = $state<string | null>(null)

  const rows = $derived(buildModelSpendBreakdown(runs, sliceBy))
  const totalSpendUsd = $derived(rows.reduce((sum, r) => sum + r.costUsd, 0))
  const maxModelSpend = $derived(Math.max(0.01, ...rows.map((r) => r.costUsd)))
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

  // Donut/Pie geometry (used when sliceBy === 'off')
  const PIE_R = 52
  const PIE_CX = 68
  const PIE_CY = 68
  const PIE_CIRC = 2 * Math.PI * PIE_R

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
</script>

{#if rows.length > 0}
  <div class={metricsStyles.chartCardPadded}>
    <div class="flex flex-wrap items-center justify-between gap-2">
      <span class="text-xs font-semibold text-foreground">Model Usage &amp; Spend</span>
      <span class={metricsStyles.chartSub}>
        {#if sliceLabel}
          Stacked spend by {sliceLabel} · priced from model token rates
        {:else if hoveredRow}
          {hoveredRow.model}: {fmtCurrency(hoveredRow.costUsd)} ({hoveredRow.sharePct.toFixed(1)}%)
        {:else}
          Share of total spend · priced from model token rates
        {/if}
      </span>
    </div>

    {#if sliceBy === 'off' || sliceBy === 'model'}
      <!-- Aggregate view: Donut/Pie chart + compact model table -->
      <div class="grid grid-cols-1 items-center gap-6 md:grid-cols-[164px_1fr]">
        <div class="flex items-center justify-center">
          <svg
            viewBox="0 0 136 136"
            class="size-34 shrink-0"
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
              stroke-width="18"
            />
            {#each pieSegments as seg (seg.model)}
              {@const dimmed = hoveredModel !== null && hoveredModel !== seg.model}
              <circle
                cx={PIE_CX}
                cy={PIE_CY}
                r={PIE_R}
                fill="none"
                stroke={seg.color}
                stroke-width={hoveredModel === seg.model ? 21 : 18}
                stroke-dasharray={`${Math.max(0.5, seg.dashLen - 0.8)} ${PIE_CIRC}`}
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
              y={PIE_CY - 2}
              text-anchor="middle"
              class="fill-foreground font-mono text-[13px] font-semibold"
            >
              {hoveredRow ? fmtCurrency(hoveredRow.costUsd) : fmtCurrency(totalSpendUsd)}
            </text>
            <text
              x={PIE_CX}
              y={PIE_CY + 12}
              text-anchor="middle"
              class="fill-muted-foreground font-mono text-[9px]"
            >
              {hoveredRow ? `${hoveredRow.sharePct.toFixed(0)}% share` : 'total spend'}
            </text>
          </svg>
        </div>

        <div class={metricsStyles.tableWrap}>
          <table class={metricsStyles.table}>
            <thead>
              <tr>
                <th class={metricsStyles.th}>Model</th>
                <th class={`${metricsStyles.th} text-right`}>Runs</th>
                <th class={`${metricsStyles.th} text-right`}>Tokens</th>
                <th class={`${metricsStyles.th} text-right`}>Spend</th>
                <th class={`${metricsStyles.th} text-right`}>Avg $/Run</th>
                <th class={`${metricsStyles.th} text-right`}>Share</th>
              </tr>
            </thead>
            <tbody>
              {#each rows as m (m.model)}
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
                      <span>{m.model}</span>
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
      </div>
    {:else}
      <!-- Sliced view (by workspace / repo / flow): Stacked horizontal bar chart -->
      <div class={metricsStyles.tableWrap}>
        <table class={metricsStyles.table}>
          <thead>
            <tr>
              <th class={metricsStyles.th}>Model</th>
              <th class={`${metricsStyles.th} text-right`}>Runs</th>
              <th class={`${metricsStyles.th} text-right`}>Tokens</th>
              <th class={`${metricsStyles.th} text-right`}>Spend</th>
              <th class={`${metricsStyles.th} text-right`}>Avg $/Run</th>
              <th class={`${metricsStyles.th} w-48`}>Spend by {sliceLabel}</th>
            </tr>
          </thead>
          <tbody>
            {#each rows as m (m.model)}
              {@const barScale = m.costUsd > 0 ? Math.max(4, (m.costUsd / maxModelSpend) * 100) : 0}
              <tr class="transition-colors hover:bg-muted/30">
                <td class={metricsStyles.td}>{m.model}</td>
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
                <td class={metricsStyles.td}>
                  <div class="flex items-center gap-2">
                    <div class="flex h-2.5 flex-1 overflow-hidden rounded-xs bg-muted/60">
                      {#if m.bySlice.length > 0}
                        {#each m.bySlice as seg (seg.key)}
                          {@const segWidth = Math.max(2, (seg.sharePct / 100) * barScale)}
                          <button
                            type="button"
                            class="h-full transition-opacity hover:opacity-80"
                            class:cursor-pointer={Boolean(onSelectSlice)}
                            style={`width: ${segWidth}%; background: ${seg.color}`}
                            title={`${m.model} · ${seg.label}: ${fmtCurrency(seg.costUsd)} (${seg.sharePct.toFixed(0)}%)`}
                            onclick={() => onSelectSlice?.(seg.key)}
                          ></button>
                        {/each}
                      {:else if barScale > 0}
                        <div
                          class="h-full rounded-xs bg-sky-500"
                          style={`width: ${barScale}%`}
                        ></div>
                      {/if}
                    </div>
                    <span class="w-8 text-right text-[10px] text-muted-foreground">
                      {m.sharePct.toFixed(0)}%
                    </span>
                  </div>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </div>
{/if}
