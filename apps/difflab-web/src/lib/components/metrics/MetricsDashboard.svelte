<script lang="ts">
  import type { MetricsApiPayload } from '$lib/server/metrics/service.js'
  import MetricsFlowsTab from './MetricsFlowsTab.svelte'
  import MetricsOverviewCharts from './MetricsOverviewCharts.svelte'
  import MetricsWorkTab from './MetricsWorkTab.svelte'
  import { metricsStyles } from './styles.js'

  type Props = {
    metrics: MetricsApiPayload | null
    owner: string
    workspaceKey?: string | null
    repoFilter?: string | null
    activeTab: 'overview' | 'flows' | 'work'
    fromDate: string
    toDate: string
    initialRunId?: string | null
    initialWorkKey?: string | null
  }

  let {
    metrics,
    owner,
    workspaceKey = null,
    repoFilter = null,
    activeTab,
    fromDate,
    toDate,
    initialRunId = null,
    initialWorkKey = null,
  }: Props = $props()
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
    <MetricsFlowsTab {metrics} {owner} {fromDate} {toDate} {initialRunId} />
  {:else}
    <MetricsWorkTab {metrics} {owner} {fromDate} {toDate} {initialWorkKey} />
  {/if}
</div>
