<script lang="ts">
  import { page } from '$app/state'
  import { AppShell, MetricsTopbarControls } from '$lib/components/index.js'
  import type { Snippet } from 'svelte'
  import type { LayoutData } from './$types.js'

  let { data, children }: { data: LayoutData; children: Snippet } = $props()

  const basePath = $derived(`/${encodeURIComponent(data.owner)}/metrics`)
  const activeTab = $derived<'analytics' | 'data'>(
    page.url.pathname.endsWith('/data') ? 'data' : 'analytics',
  )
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
  {#snippet topbarCenter()}
    <MetricsTopbarControls
      {basePath}
      repoFilter={data.repoFilter}
      tab={activeTab}
      granularity={data.granularity}
      from={data.from}
      to={data.to}
      ownerType={data.ownerType}
      executorType={data.executorType}
      mine={data.mine}
      harness={data.harness}
      model={data.model}
    />
  {/snippet}

  {@render children()}
</AppShell>
