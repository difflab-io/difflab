<script lang="ts">
  import { Badge } from '@cloudvoyant/helical-svelte'
  import type { MetricsApiPayload } from '$lib/server/metrics/service.js'
  import { fmtCompact, fmtCurrency } from './charts.js'
  import MetricsOverviewCharts from './MetricsOverviewCharts.svelte'
  import { metricsStyles } from './styles.js'

  type Props = {
    metrics: MetricsApiPayload | null
    owner: string
    workspaceKey?: string | null
    repoFilter?: string | null
    activeTab: 'overview' | 'flows' | 'history'
    fromDate: string
    toDate: string
  }

  let {
    metrics,
    owner,
    workspaceKey = null,
    repoFilter = null,
    activeTab,
    fromDate,
    toDate,
  }: Props = $props()

  function fmtUsdOptional(micros: number, runs: number): string {
    if (micros <= 0 && runs > 0) return '—'
    return fmtCurrency(micros / 1_000_000)
  }

  function fmtTokensOptional(n: number, runs: number): string {
    if (n <= 0 && runs > 0) return '—'
    return fmtCompact(n)
  }

  function fmtDuration(ms: number): string {
    if (ms <= 0) return '0s'
    const sec = Math.round(ms / 1000)
    const hr = Math.floor(sec / 3600)
    const min = Math.floor((sec % 3600) / 60)
    const rem = sec % 60
    if (hr > 0) return `${hr}h ${min}m`
    return min > 0 ? `${min}m ${rem}s` : `${rem}s`
  }

  function fmtPct(rate: number): string {
    return `${(rate * 100).toFixed(1)}%`
  }

  function parseRunLoc(metricsJson: string | null): { add: number; del: number } | null {
    if (!metricsJson) return null
    try {
      const m = JSON.parse(metricsJson) as Record<string, unknown>
      const add = typeof m.linesAdded === 'number' ? m.linesAdded : 0
      const del = typeof m.linesDeleted === 'number' ? m.linesDeleted : 0
      if (add === 0 && del === 0) return null
      return { add, del }
    } catch {
      return null
    }
  }

  const autospec = $derived(metrics?.byFlow.find((f) => f.flowName === 'autospec') ?? null)
  const autoreview = $derived(metrics?.byFlow.find((f) => f.flowName === 'autoreview') ?? null)
  const automerge = $derived(metrics?.byFlow.find((f) => f.flowName === 'automerge') ?? null)
</script>

<div class={metricsStyles.page}>
  {#if !metrics}
    <div class={metricsStyles.emptyState}>
      <p class="font-medium text-foreground">No metrics available for this scope.</p>
      <p>Run a flow with Difflab MCP and sync via <code>difflab sync</code> to populate metrics.</p>
    </div>
  {:else if activeTab === 'overview'}
    <MetricsOverviewCharts
      {metrics}
      {owner}
      {workspaceKey}
      {repoFilter}
      {fromDate}
      {toDate}
    />
  {:else if activeTab === 'flows'}
    <div class={metricsStyles.funnelGrid}>
      <div class={metricsStyles.panel}>
        <div class={metricsStyles.panelHeader}>
          <span class={metricsStyles.panelTitle}>Autospec</span>
          <Badge variant="outline">Spec funnel</Badge>
        </div>
        <div class={`${metricsStyles.panelBody} flex flex-col gap-2 font-mono`}>
          <div class="flex justify-between">
            <span>Runs</span>
            <span>{autospec?.counters.runs ?? 0}</span>
          </div>
          <div class="flex justify-between">
            <span>Executed</span>
            <span class="text-emerald-600 dark:text-emerald-400">
              {autospec?.counters.custom.executed ?? autospec?.counters.succeeded ?? 0}
            </span>
          </div>
          <div class="flex justify-between">
            <span>PRs merged</span>
            <span class="text-violet-600 dark:text-violet-400">
              {autospec?.counters.prsMerged ?? autospec?.counters.custom.prsLinked ?? 0}
            </span>
          </div>
          <div class="flex justify-between">
            <span>Defects caused</span>
            <span
              class={(autospec?.counters.defectsCaused ?? 0) > 0
                ? 'text-rose-600 dark:text-rose-400'
                : ''}
            >
              {autospec?.counters.defectsCaused ?? 0}
            </span>
          </div>
          <div class="flex justify-between text-muted-foreground">
            <span>Spend</span>
            <span>
              {fmtUsdOptional(autospec?.counters.costUsdMicros ?? 0, autospec?.counters.runs ?? 0)}
            </span>
          </div>
        </div>
      </div>

      <div class={metricsStyles.panel}>
        <div class={metricsStyles.panelHeader}>
          <span class={metricsStyles.panelTitle}>Autoreview</span>
          <Badge variant="outline">Code review</Badge>
        </div>
        <div class={`${metricsStyles.panelBody} flex flex-col gap-2 font-mono`}>
          <div class="flex justify-between">
            <span>Runs</span>
            <span>{autoreview?.counters.runs ?? 0}</span>
          </div>
          <div class="flex justify-between">
            <span>Succeeded</span>
            <span class="text-emerald-600 dark:text-emerald-400">
              {autoreview?.counters.succeeded ?? 0}
            </span>
          </div>
          <div class="flex justify-between">
            <span>Avg duration</span>
            <span>
              {fmtDuration(
                autoreview && autoreview.counters.runs > 0
                  ? autoreview.counters.durationMs / autoreview.counters.runs
                  : 0,
              )}
            </span>
          </div>
          <div class="flex justify-between text-muted-foreground">
            <span>Spend</span>
            <span>
              {fmtUsdOptional(
                autoreview?.counters.costUsdMicros ?? 0,
                autoreview?.counters.runs ?? 0,
              )}
            </span>
          </div>
        </div>
      </div>

      <div class={metricsStyles.panel}>
        <div class={metricsStyles.panelHeader}>
          <span class={metricsStyles.panelTitle}>Automerge</span>
          <Badge variant="outline">Merge safety</Badge>
        </div>
        <div class={`${metricsStyles.panelBody} flex flex-col gap-2 font-mono`}>
          <div class="flex justify-between">
            <span>Runs / Auto-merged</span>
            <span>{automerge?.counters.runs ?? 0} / {metrics.totals.prsAutomerged}</span>
          </div>
          <div class="flex justify-between">
            <span>Defects caused</span>
            <span>{automerge?.counters.defectsCaused ?? 0}</span>
          </div>
          <div class="flex justify-between">
            <span>PRs autorun / Cycles</span>
            <span>{fmtPct(metrics.autorunRate)} · {metrics.avgReviewCycles.toFixed(1)}</span>
          </div>
          <div class="flex justify-between text-muted-foreground">
            <span>Spend</span>
            <span>
              {fmtUsdOptional(
                automerge?.counters.costUsdMicros ?? 0,
                automerge?.counters.runs ?? 0,
              )}
            </span>
          </div>
        </div>
      </div>
    </div>

    <div class={metricsStyles.panel}>
      <div class={metricsStyles.panelHeader}>
        <span class={metricsStyles.panelTitle}>All flows</span>
      </div>
      <div class={metricsStyles.tableWrap}>
        <table class={metricsStyles.table}>
          <thead>
            <tr>
              <th class={metricsStyles.th}>Flow</th>
              <th class={`${metricsStyles.th} text-right`}>Runs</th>
              <th class={`${metricsStyles.th} text-right`}>Succeeded</th>
              <th class={`${metricsStyles.th} text-right`}>PRs</th>
              <th class={`${metricsStyles.th} text-right`}>LOC (+/-)</th>
              <th class={`${metricsStyles.th} text-right`}>Defects</th>
              <th class={`${metricsStyles.th} text-right`}>Tokens</th>
              <th class={`${metricsStyles.th} text-right`}>Spend</th>
              <th class={`${metricsStyles.th} text-right`}>Total Time</th>
            </tr>
          </thead>
          <tbody>
            {#each metrics.byFlow as row (row.flowName)}
              <tr>
                <td class={metricsStyles.td}>{row.flowName}</td>
                <td class={`${metricsStyles.td} text-right`}>{row.counters.runs}</td>
                <td class={`${metricsStyles.td} text-right text-emerald-600 dark:text-emerald-400`}>
                  {row.counters.succeeded}
                </td>
                <td class={`${metricsStyles.td} text-right`}>{row.counters.prsMerged}</td>
                <td class={`${metricsStyles.td} text-right`}>
                  {#if row.counters.linesAdded + row.counters.linesDeleted > 0}
                    <span class={metricsStyles.diffAdd}>
                      +{fmtCompact(row.counters.linesAdded)}
                    </span>
                    {' '}
                    <span class={metricsStyles.diffDel}>
                      -{fmtCompact(row.counters.linesDeleted)}
                    </span>
                  {:else}
                    <span class="text-muted-foreground">—</span>
                  {/if}
                </td>
                <td
                  class={`${metricsStyles.td} text-right ${row.counters.defectsCaused > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-muted-foreground'}`}
                >
                  {row.counters.defectsCaused}
                </td>
                <td class={`${metricsStyles.td} text-right`}>
                  {fmtTokensOptional(
                    row.counters.tokensInput +
                      row.counters.tokensOutput +
                      row.counters.tokensCached,
                    row.counters.runs,
                  )}
                </td>
                <td class={`${metricsStyles.td} text-right`}>
                  {fmtUsdOptional(row.counters.costUsdMicros, row.counters.runs)}
                </td>
                <td class={`${metricsStyles.td} text-right`}>
                  {fmtDuration(row.counters.durationMs)}
                </td>
              </tr>
            {:else}
              <tr>
                <td colspan="9" class={`${metricsStyles.tdMuted} text-center`}>
                  No flow runs in this scope.
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    </div>
  {:else}
    <div class={metricsStyles.panel}>
      <div class={metricsStyles.panelHeader}>
        <span class={metricsStyles.panelTitle}>Recent flow runs &amp; attribution</span>
        <span class="font-mono text-[10px] text-muted-foreground">
          {metrics.recentRuns.length} runs in range
        </span>
      </div>
      <div class={metricsStyles.tableWrap}>
        <table class={metricsStyles.table}>
          <thead>
            <tr>
              <th class={metricsStyles.th}>Flow</th>
              <th class={metricsStyles.th}>Workspace</th>
              <th class={metricsStyles.th}>PR</th>
              <th class={`${metricsStyles.th} text-right`}>LOC</th>
              <th class={metricsStyles.th}>Executor</th>
              <th class={metricsStyles.th}>Status</th>
              <th class={`${metricsStyles.th} text-right`}>Spend</th>
              <th class={metricsStyles.th}>Started</th>
            </tr>
          </thead>
          <tbody>
            {#each metrics.recentRuns as run (run.id)}
              {@const loc = parseRunLoc(run.metricsJson)}
              <tr>
                <td class={metricsStyles.td}>{run.flowName}</td>
                <td class={metricsStyles.tdMuted}>{run.workspaceKey ?? '—'}</td>
                <td class={metricsStyles.tdMuted}>
                  {#if run.externalPrRef}
                    <a
                      href={run.externalPrRef}
                      target="_blank"
                      rel="noreferrer"
                      class="underline-offset-2 hover:underline"
                    >
                      #{run.externalPrRef.split('/').at(-1)}
                    </a>
                  {:else}
                    —
                  {/if}
                </td>
                <td class={`${metricsStyles.td} text-right`}>
                  {#if loc}
                    <span class={metricsStyles.diffAdd}>+{fmtCompact(loc.add)}</span>
                    {' '}
                    <span class={metricsStyles.diffDel}>-{fmtCompact(loc.del)}</span>
                  {:else}
                    <span class="text-muted-foreground">—</span>
                  {/if}
                </td>
                <td class={metricsStyles.td}>{run.executorType}</td>
                <td
                  class={`${metricsStyles.td} ${run.status === 'succeeded' ? 'text-emerald-600 dark:text-emerald-400' : run.status === 'failed' ? 'text-rose-600 dark:text-rose-400' : ''}`}
                >
                  {run.status}
                </td>
                <td class={`${metricsStyles.td} text-right`}>
                  {run.costUsdMicros != null ? fmtCurrency(run.costUsdMicros / 1_000_000) : '—'}
                </td>
                <td class={metricsStyles.tdMuted}>{run.startedAt.slice(0, 16)}</td>
              </tr>
            {:else}
              <tr>
                <td colspan="8" class={`${metricsStyles.tdMuted} text-center`}>
                  No flow runs recorded in this date range.
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    </div>
  {/if}
</div>
