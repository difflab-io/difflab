<script lang="ts">
  import { AppShell, MetricsDashboard } from '$lib/components/index.js'
  import type { PageData } from './$types.js'

  let { data }: { data: PageData } = $props()
</script>

<svelte:head>
  <title>Metrics · {data.owner} · Difflab</title>
</svelte:head>

<AppShell
  mode={data.mode}
  owner={data.owner}
  repoSlug={data.repoFilter}
  activeSection="metrics"
  accounts={data.accounts}
  workspaces={data.workspaces}
  userLabel={data.userLabel}
>
  <MetricsDashboard
    metrics={data.metrics}
    owner={data.owner}
    repoFilter={data.repoFilter}
    basePath={`/${encodeURIComponent(data.owner)}/metrics`}
    initialTab={data.tab}
    initialFrom={data.from}
    initialTo={data.to}
    initialGranularity={data.granularity}
    initialExecutorType={data.executorType}
    initialMine={data.mine}
  />
</AppShell>
