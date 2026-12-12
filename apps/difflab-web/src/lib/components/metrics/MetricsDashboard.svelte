<script lang="ts">
  import type { MetricsApiPayload } from '$lib/server/metrics/service.js'
  import MetricsOverviewCharts from './MetricsOverviewCharts.svelte'
  import MetricsWorkTab from './MetricsWorkTab.svelte'
  import { metricsStyles } from './styles.js'

  type Props = {
    metrics: MetricsApiPayload | null
    owner: string
    workspaceKey?: string | null
    repoFilter?: string | null
    activeTab: 'analytics' | 'data'
    fromDate: string
    toDate: string
    executorType?: 'human' | 'bot' | null
    mine?: boolean
    initialSlice?: 'off' | 'workspace' | 'repo' | 'flow'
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
    executorType = null,
    mine = false,
    initialSlice = 'off',
    initialRunId = null,
    initialWorkKey = null,
  }: Props = $props()
</script>

<div class={metricsStyles.shell}>
  {#if !metrics}
    <div class="p-6">
      <div class={metricsStyles.emptyState}>
        <p class="font-medium text-foreground">No metrics available for this scope.</p>
        <p>Run a flow with Difflab MCP and sync via <code>difflab sync</code> to populate metrics.</p>
      </div>
    </div>
  {:else if activeTab === 'analytics'}
    <MetricsOverviewCharts
      {metrics}
      {owner}
      {workspaceKey}
      {repoFilter}
      {fromDate}
      {toDate}
      {executorType}
      {mine}
      {initialSlice}
      {initialRunId}
    />
  {:else}
    <MetricsWorkTab
      {metrics}
      {owner}
      {workspaceKey}
      {repoFilter}
      {fromDate}
      {toDate}
      {executorType}
      {mine}
      {initialWorkKey}
    />
  {/if}
</div>
