<script lang="ts">
  import { MetricsDashboard } from '$lib/components/index.js'
  import type { PageData } from './$types.js'

  let { data }: { data: PageData } = $props()
</script>

<svelte:head>
  <title>Metrics · {data.owner}/{data.workspaceKey} · Difflab</title>
</svelte:head>

<MetricsDashboard
  metrics={data.metrics}
  owner={data.owner}
  workspaceKey={data.workspaceKey}
  repoFilter={data.repoFilter}
  activeTab="analytics"
  fromDate={data.from}
  toDate={data.to}
  ownerType={data.ownerType}
  executorType={data.executorType}
  mine={data.mine}
  harness={data.harness}
  model={data.model}
  initialSlice={data.initialSlice}
  initialWorkKey={data.initialWorkKey}
/>
