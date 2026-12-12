<script lang="ts">
  import { AppShell, MetricsDashboard, MetricsTopbarControls } from '$lib/components/index.js'
  import type { PageData } from './$types.js'

  let { data }: { data: PageData } = $props()

  const basePath = $derived(`/${encodeURIComponent(data.owner)}/metrics`)
</script>

<svelte:head>
  <title>Metrics · {data.owner} · Difflab</title>
</svelte:head>

<AppShell
  flush
  mode={data.mode}
  owner={data.owner}
  repoSlug={data.repoFilter}
  activeSection="metrics"
  accounts={data.accounts}
  workspaces={data.workspaces}
  userLabel={data.userLabel}
>
  {#snippet topbarActions()}
    <MetricsTopbarControls
      {basePath}
      repoFilter={data.repoFilter}
      tab={data.tab}
      granularity={data.granularity}
      from={data.from}
      to={data.to}
      orgCreatedAt={data.metrics?.orgCreatedAt ?? null}
      executorType={data.executorType}
      mine={data.mine}
    />
  {/snippet}

  <MetricsDashboard
    metrics={data.metrics}
    owner={data.owner}
    repoFilter={data.repoFilter}
    activeTab={data.tab}
    fromDate={data.from}
    toDate={data.to}
    executorType={data.executorType}
    mine={data.mine}
    initialSlice={data.initialSlice}
    initialRunId={data.initialRunId}
    initialWorkKey={data.initialWorkKey}
  />
</AppShell>
