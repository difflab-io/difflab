<script lang="ts">
  import { AppShell, MetricsDashboard, MetricsTopbarControls } from '$lib/components/index.js'
  import type { PageData } from './$types.js'

  let { data }: { data: PageData } = $props()

  const basePath = $derived(
    `/${encodeURIComponent(data.owner)}/${encodeURIComponent(data.workspaceKey)}/metrics`,
  )
</script>

<svelte:head>
  <title>Metrics · {data.owner}/{data.workspaceKey} · Difflab</title>
</svelte:head>

<AppShell
  mode={data.mode}
  owner={data.owner}
  workspaceKey={data.workspaceKey}
  workspaceName={data.workspace.name}
  workspaceIcon={data.workspace.icon}
  workspaceColor={data.workspace.color}
  repoSlug={data.repoFilter}
  repositories={data.workspace.gitRemotes.map((r) => ({ slug: r.slug, remoteUrl: r.remoteUrl }))}
  visibility={data.workspace.visibility}
  activeSection="metrics"
  accounts={data.accounts}
  workspaces={data.workspaces}
  userLabel={data.userLabel}
>
  {#snippet topbarActions()}
    <MetricsTopbarControls
      {basePath}
      workspaceKey={data.workspaceKey}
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
    workspaceKey={data.workspaceKey}
    repoFilter={data.repoFilter}
    activeTab={data.tab}
    fromDate={data.from}
    toDate={data.to}
  />
</AppShell>
