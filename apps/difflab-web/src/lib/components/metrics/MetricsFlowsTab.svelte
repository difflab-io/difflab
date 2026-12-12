<script lang="ts">
  import { Badge } from '@cloudvoyant/helical-svelte'
  import { ExternalLink } from 'lucide-svelte'
  import type { MetricsApiPayload } from '$lib/server/metrics/service.js'
  import {
    colorForSeriesKey,
    computeDiffBlocks,
    fmtCompact,
    fmtCurrency,
    fmtInt,
  } from './charts.js'
  import { metricsStyles } from './styles.js'

  type Props = {
    metrics: MetricsApiPayload
    owner: string
    fromDate: string
    toDate: string
  }

  let { metrics, owner, fromDate, toDate }: Props = $props()

  let runSort = $state<'loc' | 'spend' | 'duration' | 'recent'>('loc')
  let runFilter = $state<'all' | 'bugs' | 'failed'>('all')
  let flowFilter = $state<string | null>(null)

  type EnrichedRun = {
    id: string
    flowName: string
    workspaceKey: string
    workspaceColor: string
    repoLabel: string
    prUrl: string | null
    prNumber: string | null
    prTitle: string | null
    issueRef: string | null
    branchName: string | null
    status: string
    durationMs: number
    linesAdded: number
    linesDeleted: number
    locChurn: number
    costUsd: number
    tokens: number
    models: string[]
    harness: string | null
    isBug: boolean
    startedAt: string
  }

  function parseMetrics(raw: string | null): Record<string, unknown> {
    if (!raw) return {}
    try {
      const p = JSON.parse(raw)
      return p && typeof p === 'object' ? (p as Record<string, unknown>) : {}
    } catch {
      return {}
    }
  }

  function formatDuration(ms: number): string {
    if (ms <= 0) return '—'
    const sec = Math.round(ms / 1000)
    const hr = Math.floor(sec / 3600)
    const min = Math.floor((sec % 3600) / 60)
    const rem = sec % 60
    if (hr > 0) return `${hr}h ${min}m`
    return min > 0 ? `${min}m ${rem}s` : `${rem}s`
  }

  function shortRepo(slug: string | null): string {
    if (!slug) return '—'
    const parts = slug.split('--')
    return parts.length >= 3 ? `${parts[1]}/${parts.slice(2).join('--')}` : slug
  }

  function shortModel(model: string): string {
    return model
      .replace(/^anthropic\//i, '')
      .replace(/^google\//i, '')
      .replace(/^openai\//i, '')
      .replace(/-medium$/i, '')
  }

  const enrichedRuns = $derived.by((): EnrichedRun[] => {
    return metrics.recentRuns.map((run) => {
      const m = parseMetrics(run.metricsJson)
      const linesAdded = typeof m.linesAdded === 'number' ? m.linesAdded : 0
      const linesDeleted = typeof m.linesDeleted === 'number' ? m.linesDeleted : 0
      const prTitle = typeof m.prTitle === 'string' && m.prTitle.trim() ? m.prTitle.trim() : null
      const models = Array.isArray(m.models)
        ? m.models.filter((v): v is string => typeof v === 'string')
        : []
      const harness = typeof m.harness === 'string' ? m.harness : null
      const isBug =
        (typeof m.bugsTracked === 'number' && m.bugsTracked > 0) ||
        (typeof m.defectsCaused === 'number' && m.defectsCaused > 0)
      const ws = run.workspaceKey ?? 'UNSCOPED'
      return {
        id: run.id,
        flowName: run.flowName,
        workspaceKey: ws,
        workspaceColor: colorForSeriesKey(ws),
        repoLabel: shortRepo(run.repoSlug),
        prUrl: run.externalPrRef,
        prNumber: run.externalPrRef ? (run.externalPrRef.split('/').at(-1) ?? null) : null,
        prTitle,
        issueRef: run.externalIssueRef,
        branchName: run.branchName,
        status: run.status,
        durationMs: run.durationMs ?? 0,
        linesAdded,
        linesDeleted,
        locChurn: linesAdded + linesDeleted,
        costUsd: (run.costUsdMicros ?? 0) / 1_000_000,
        tokens: (run.tokensInput ?? 0) + (run.tokensOutput ?? 0) + (run.tokensCached ?? 0),
        models,
        harness,
        isBug,
        startedAt: run.startedAt,
      }
    })
  })

  const filteredRuns = $derived.by(() => {
    const list = enrichedRuns.filter((r) => {
      if (flowFilter && r.flowName !== flowFilter) return false
      if (runFilter === 'bugs' && !r.isBug) return false
      if (runFilter === 'failed' && r.status !== 'failed') return false
      return true
    })
    list.sort((a, b) => {
      if (runSort === 'loc') return b.locChurn - a.locChurn || b.costUsd - a.costUsd
      if (runSort === 'spend') return b.costUsd - a.costUsd || b.locChurn - a.locChurn
      if (runSort === 'duration') return b.durationMs - a.durationMs
      return b.startedAt.localeCompare(a.startedAt)
    })
    return list.slice(0, 25)
  })

  const sortedFlows = $derived(
    [...metrics.byFlow].sort((a, b) => b.counters.runs - a.counters.runs),
  )

  const modelBreakdown = $derived.by(() => {
    const map = new Map<
      string,
      { model: string; runs: number; tokens: number; costUsd: number; locChurn: number }
    >()
    for (const run of enrichedRuns) {
      const key = run.models[0] ? shortModel(run.models[0]) : 'unrecorded'
      const cur = map.get(key) ?? { model: key, runs: 0, tokens: 0, costUsd: 0, locChurn: 0 }
      cur.runs += 1
      cur.tokens += run.tokens
      cur.costUsd += run.costUsd
      cur.locChurn += run.locChurn
      map.set(key, cur)
    }
    return [...map.values()].sort((a, b) => b.costUsd - a.costUsd || b.runs - a.runs)
  })

  const totalModelSpend = $derived(
    Math.max(
      0.01,
      modelBreakdown.reduce((sum, m) => sum + m.costUsd, 0),
    ),
  )

  const bugCount = $derived(enrichedRuns.filter((r) => r.isBug).length)
  const failedCount = $derived(enrichedRuns.filter((r) => r.status === 'failed').length)
</script>

<!-- 1. Dynamic Per-Flow Summary Cards (click a card to filter runs below) -->
<div class={metricsStyles.funnelGrid}>
  {#each sortedFlows as flow (flow.flowName)}
    {@const c = flow.counters}
    {@const successRate = c.runs > 0 ? (c.succeeded / c.runs) * 100 : 0}
    {@const spendUsd = c.costUsdMicros / 1_000_000}
    {@const avgSpend = c.runs > 0 && spendUsd > 0 ? spendUsd / c.runs : null}
    {@const avgDur = c.runs > 0 ? c.durationMs / c.runs : 0}
    {@const diff = computeDiffBlocks(c.linesAdded, c.linesDeleted, 5)}
    {@const isSelected = flowFilter === flow.flowName}
    <button
      type="button"
      class={`${metricsStyles.panel} cursor-pointer text-left transition-colors hover:border-foreground/40 ${isSelected ? 'ring-1 ring-primary' : ''}`}
      onclick={() => (flowFilter = isSelected ? null : flow.flowName)}
    >
      <div class={metricsStyles.panelHeader}>
        <div class="flex items-center gap-2">
          <span class={metricsStyles.panelTitle}>{flow.flowName}</span>
          <span class="font-mono text-[10px] text-muted-foreground">{c.runs} runs</span>
        </div>
        <Badge variant="outline">
          <span class={successRate >= 90 ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}>
            {successRate.toFixed(0)}% ok
          </span>
        </Badge>
      </div>
      <div class={`${metricsStyles.panelBody} flex flex-col gap-1.5 font-mono text-[11px]`}>
        <div class="flex justify-between">
          <span class="text-muted-foreground">PRs merged</span>
          <span class="text-violet-600 dark:text-violet-400">{c.prsMerged}</span>
        </div>
        <div class="flex justify-between">
          <span class="text-muted-foreground">LOC delta</span>
          {#if c.linesAdded + c.linesDeleted > 0}
            <span class="inline-flex items-center gap-1.5">
              <span class={metricsStyles.diffAdd}>+{fmtCompact(c.linesAdded)}</span>
              <span class={metricsStyles.diffDel}>-{fmtCompact(c.linesDeleted)}</span>
              <span class={metricsStyles.diffBlocks} aria-hidden="true">
                {#each Array(diff.green) as _, i (`fg-${i}`)}
                  <span class={metricsStyles.diffBlockAdd}></span>
                {/each}
                {#each Array(diff.red) as _, i (`fr-${i}`)}
                  <span class={metricsStyles.diffBlockDel}></span>
                {/each}
              </span>
            </span>
          {:else}
            <span class="text-muted-foreground">—</span>
          {/if}
        </div>
        <div class="flex justify-between">
          <span class="text-muted-foreground">Spend (avg/run)</span>
          <span>
            {spendUsd > 0 ? `${fmtCurrency(spendUsd)} (${fmtCurrency(avgSpend ?? 0)})` : '—'}
          </span>
        </div>
        <div class="flex justify-between">
          <span class="text-muted-foreground">Avg duration · Defects</span>
          <span>
            {formatDuration(avgDur)} ·
            <span class={c.defectsCaused > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-muted-foreground'}>
              {c.defectsCaused}
            </span>
          </span>
        </div>
      </div>
    </button>
  {/each}
</div>

<!-- 2. Biggest Tickets & Notable Flow Runs (with PR + Linear links) -------- -->
<div class={metricsStyles.panel}>
  <div class={metricsStyles.panelHeader}>
    <div class="flex flex-wrap items-center gap-2">
      <span class={metricsStyles.panelTitle}>
        Notable Tickets &amp; Shipped PRs
        {#if flowFilter}
          <span class="font-normal text-muted-foreground">· {flowFilter}</span>
        {/if}
      </span>
      <div class={metricsStyles.segmented}>
        <button
          type="button"
          class={runFilter === 'all'
            ? metricsStyles.segmentedItemActive
            : metricsStyles.segmentedItem}
          onclick={() => (runFilter = 'all')}
        >
          All ({enrichedRuns.length})
        </button>
        <button
          type="button"
          class={runFilter === 'bugs'
            ? metricsStyles.segmentedItemActive
            : metricsStyles.segmentedItem}
          onclick={() => (runFilter = 'bugs')}
        >
          Bugs ({bugCount})
        </button>
        <button
          type="button"
          class={runFilter === 'failed'
            ? metricsStyles.segmentedItemActive
            : metricsStyles.segmentedItem}
          onclick={() => (runFilter = 'failed')}
        >
          Failed ({failedCount})
        </button>
      </div>
    </div>

    <div class="flex items-center gap-1.5 font-mono text-[10px]">
      <span class="text-muted-foreground">Sort:</span>
      <div class={metricsStyles.segmented}>
        {#each [{ id: 'loc', label: 'LOC' }, { id: 'spend', label: 'Spend' }, { id: 'duration', label: 'Time' }, { id: 'recent', label: 'Recent' }] as const as s (s.id)}
          <button
            type="button"
            class={runSort === s.id
              ? metricsStyles.segmentedItemActive
              : metricsStyles.segmentedItem}
            onclick={() => (runSort = s.id)}
          >
            {s.label}
          </button>
        {/each}
      </div>
    </div>
  </div>

  <div class={metricsStyles.tableWrap}>
    <table class={metricsStyles.table}>
      <thead>
        <tr>
          <th class={metricsStyles.th}>Ticket / PR</th>
          <th class={metricsStyles.th}>Workspace</th>
          <th class={metricsStyles.th}>Flow</th>
          <th class={`${metricsStyles.th} text-right`}>LOC diffstat</th>
          <th class={`${metricsStyles.th} text-right`}>Spend</th>
          <th class={metricsStyles.th}>Model</th>
          <th class={`${metricsStyles.th} text-right`}>Duration</th>
          <th class={metricsStyles.th}>Status</th>
        </tr>
      </thead>
      <tbody>
        {#each filteredRuns as run (run.id)}
          {@const diff = computeDiffBlocks(run.linesAdded, run.linesDeleted, 5)}
          <tr class="transition-colors hover:bg-muted/35">
            <td class={`${metricsStyles.td} max-w-[360px]`}>
              <div class="flex flex-col gap-0.5">
                <div class="flex items-center gap-1.5">
                  {#if run.issueRef}
                    <a
                      href={`https://linear.app/issue/${encodeURIComponent(run.issueRef)}`}
                      target="_blank"
                      rel="noreferrer"
                      class="shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] font-semibold text-foreground hover:underline"
                    >
                      {run.issueRef}
                    </a>
                  {/if}
                  {#if run.isBug}
                    <span class="shrink-0 rounded bg-rose-500/15 px-1 py-0.5 text-[9px] font-semibold text-rose-600 dark:text-rose-400">
                      BUG
                    </span>
                  {/if}
                  {#if run.prUrl}
                    <a
                      href={run.prUrl}
                      target="_blank"
                      rel="noreferrer"
                      class="inline-flex min-w-0 items-center gap-1 truncate font-sans text-xs font-medium text-foreground hover:underline"
                      title={run.prTitle ?? run.prUrl}
                    >
                      <span class="truncate">{run.prTitle ?? `${run.repoLabel} #${run.prNumber}`}</span>
                      <ExternalLink class="size-3 shrink-0 text-muted-foreground" />
                    </a>
                  {:else}
                    <span class="truncate font-sans text-xs text-muted-foreground">
                      {run.branchName ?? run.repoLabel}
                    </span>
                  {/if}
                </div>
                <span class="truncate text-[10px] text-muted-foreground">
                  {run.repoLabel}{run.prNumber ? ` · #${run.prNumber}` : ''} · {run.startedAt.slice(0, 10)}
                </span>
              </div>
            </td>
            <td class={metricsStyles.td}>
              <a
                href={`/${encodeURIComponent(owner)}/${encodeURIComponent(run.workspaceKey)}/metrics?granularity=${metrics.granularity}&from=${fromDate}&to=${toDate}`}
                class="inline-flex items-center gap-1.5 hover:underline"
              >
                <span
                  class="inline-block size-2 shrink-0 rounded-full"
                  style={`background: ${run.workspaceColor}`}
                ></span>
                <span>{run.workspaceKey}</span>
              </a>
            </td>
            <td class={metricsStyles.tdMuted}>{run.flowName}</td>
            <td class={`${metricsStyles.td} text-right`}>
              {#if run.locChurn > 0}
                <div class="inline-flex items-center gap-1.5">
                  <span class={metricsStyles.diffAdd}>+{fmtInt(run.linesAdded)}</span>
                  <span class={metricsStyles.diffDel}>-{fmtInt(run.linesDeleted)}</span>
                  <span class={metricsStyles.diffBlocks} aria-hidden="true">
                    {#each Array(diff.green) as _, i (`rg-${i}`)}
                      <span class={metricsStyles.diffBlockAdd}></span>
                    {/each}
                    {#each Array(diff.red) as _, i (`rr-${i}`)}
                      <span class={metricsStyles.diffBlockDel}></span>
                    {/each}
                  </span>
                </div>
              {:else}
                <span class="text-muted-foreground">—</span>
              {/if}
            </td>
            <td class={`${metricsStyles.td} text-right`}>
              {run.costUsd > 0 ? fmtCurrency(run.costUsd) : '—'}
            </td>
            <td class={metricsStyles.tdMuted}>
              {run.models[0] ? shortModel(run.models[0]) : '—'}
            </td>
            <td class={`${metricsStyles.tdMuted} text-right`}>
              {formatDuration(run.durationMs)}
            </td>
            <td
              class={`${metricsStyles.td} ${run.status === 'succeeded' ? 'text-emerald-600 dark:text-emerald-400' : run.status === 'failed' ? 'text-rose-600 dark:text-rose-400' : 'text-muted-foreground'}`}
            >
              {run.status}
            </td>
          </tr>
        {:else}
          <tr>
            <td colspan="8" class={`${metricsStyles.tdMuted} text-center`}>
              No matching flow runs in this filter.
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
</div>

<!-- 3. Model & Cost Efficiency Breakdown ----------------------------------- -->
{#if modelBreakdown.length > 0}
  <div class={metricsStyles.panel}>
    <div class={metricsStyles.panelHeader}>
      <span class={metricsStyles.panelTitle}>Model Usage &amp; Spend Breakdown</span>
      <span class="font-mono text-[10px] text-muted-foreground">
        Priced from per-model token rates
      </span>
    </div>
    <div class={metricsStyles.tableWrap}>
      <table class={metricsStyles.table}>
        <thead>
          <tr>
            <th class={metricsStyles.th}>Model</th>
            <th class={`${metricsStyles.th} text-right`}>Runs</th>
            <th class={`${metricsStyles.th} text-right`}>Tokens</th>
            <th class={`${metricsStyles.th} text-right`}>Total Spend</th>
            <th class={`${metricsStyles.th} text-right`}>Avg $/Run</th>
            <th class={`${metricsStyles.th} w-36`}>Spend Share</th>
          </tr>
        </thead>
        <tbody>
          {#each modelBreakdown as m (m.model)}
            {@const sharePct = Math.min(100, (m.costUsd / totalModelSpend) * 100)}
            <tr>
              <td class={metricsStyles.td}>{m.model}</td>
              <td class={`${metricsStyles.td} text-right`}>{m.runs}</td>
              <td class={`${metricsStyles.td} text-right`}>
                {m.tokens > 0 ? fmtCompact(m.tokens) : '—'}
              </td>
              <td class={`${metricsStyles.td} text-right`}>
                {m.costUsd > 0 ? fmtCurrency(m.costUsd) : '—'}
              </td>
              <td class={`${metricsStyles.tdMuted} text-right`}>
                {m.costUsd > 0 && m.runs > 0 ? fmtCurrency(m.costUsd / m.runs) : '—'}
              </td>
              <td class={metricsStyles.td}>
                <div class="flex items-center gap-2">
                  <div class="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                    <div
                      class="h-full rounded-full bg-sky-500"
                      style={`width: ${Math.max(2, Math.round(sharePct))}%`}
                    ></div>
                  </div>
                  <span class="w-9 text-right text-[10px] text-muted-foreground">
                    {sharePct.toFixed(0)}%
                  </span>
                </div>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  </div>
{/if}
