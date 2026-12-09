<script lang="ts">
  import { AppShell, MetricsDashboard } from '$lib/components/index.js'
  import type { PageData } from './$types.js'

  let { data }: { data: PageData } = $props()
</script>

<svelte:head>
  <title>Metrics · {data.owner}/{data.workspaceKey} · Difflab</title>
</svelte:head>

<AppShell
  mode={data.mode}
  owner={data.owner}
  workspaceKey={data.workspaceKey}
  repoSlug={data.repoFilter}
  activeSection="metrics"
  accounts={data.accounts}
  workspaces={data.workspaces}
  userLabel={data.userLabel}
>
  <MetricsDashboard
    metrics={data.metrics}
    owner={data.owner}
    workspaceKey={data.workspaceKey}
    repoFilter={data.repoFilter}
    basePath={`/${encodeURIComponent(data.owner)}/${encodeURIComponent(data.workspaceKey)}/metrics`}
    initialTab={data.tab}
    initialFrom={data.from}
    initialTo={data.to}
    initialGranularity={data.granularity}
    initialExecutorType={data.executorType}
    initialMine={data.mine}
  />
</AppShell>
