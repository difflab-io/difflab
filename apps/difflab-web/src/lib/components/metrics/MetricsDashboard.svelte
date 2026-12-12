<script lang="ts">
  import type { MetricsApiPayload } from '$lib/server/metrics/service.js'
  import { fmtCompact, fmtCurrency } from './charts.js'
  import MetricsFlowsTab from './MetricsFlowsTab.svelte'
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
    <MetricsFlowsTab {metrics} {owner} {fromDate} {toDate} />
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
