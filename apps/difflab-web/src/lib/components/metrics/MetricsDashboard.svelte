<script lang="ts">
  import { VStack } from '@cloudvoyant/helical-svelte'
  import type { MetricsApiPayload } from '$lib/server/api/services/metrics/index.js'
  import type { SliceDimension } from '$lib/metrics/view-models.js'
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
    ownerType?: 'user' | 'team' | null
    executorType?: 'human' | 'bot' | null
    mine?: boolean
    harness?: string | null
    model?: string | null
    initialSlice?: SliceDimension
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
    ownerType = null,
    executorType = null,
    mine = false,
    harness = null,
    model = null,
    initialSlice = 'off',
    initialWorkKey = null,
  }: Props = $props()
</script>

<VStack class={metricsStyles.page}>
  {#if !metrics}
    <div class="p-6">
      <div class={metricsStyles.emptyState}>
        <p class="font-medium text-foreground">No metrics available for this scope.</p>
        <p>
          Run a flow with Difflab MCP and sync via <code>difflab sync</code> to populate metrics.
        </p>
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
      {ownerType}
      {executorType}
      {mine}
      {harness}
      {model}
      {initialSlice}
    />
  {:else}
    <MetricsWorkTab
      {metrics}
      {owner}
      {workspaceKey}
      {repoFilter}
      {fromDate}
      {toDate}
      {ownerType}
      {executorType}
      {mine}
      {harness}
      {model}
      {initialWorkKey}
    />
  {/if}
</VStack>
