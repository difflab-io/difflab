<script lang="ts">
  import { page } from '$app/state'
  import { AppShell, MetricsTopbarControls, type ShellSection } from '$lib/components/index.js'
  import type { Snippet } from 'svelte'
  import type { LayoutData } from './$types.js'

  let { data, children }: { data: LayoutData; children: Snippet } = $props()

  const activeSection = $derived.by((): ShellSection => {
    const segments = page.url.pathname.split('/').filter(Boolean)
    const section = segments[2]
    if (section === 'plans') return 'plans'
    if (section === 'flows') return 'flows'
    if (section === 'reviews') return 'reviews'
    if (section === 'metrics') return 'metrics'
    return 'home'
  })

  const repoFilter = $derived(page.url.searchParams.get('repoFilter'))
  const activeRemote = $derived(
    repoFilter
      ? (data.workspace?.gitRemotes.find((remote) => remote.slug === repoFilter) ?? null)
      : null,
  )

  const metricsBasePath = $derived(
    `/${encodeURIComponent(data.owner)}/${encodeURIComponent(data.workspace?.key ?? '')}/metrics`,
  )
  const metricsTab = $derived<'analytics' | 'data'>(
    page.url.pathname.endsWith('/data') ? 'data' : 'analytics',
  )
  const metricsGranularity = $derived<'week' | 'month' | 'year'>(
    page.data.granularity === 'week' || page.data.granularity === 'year'
      ? page.data.granularity
      : 'month',
  )
  const metricsOwnerType = $derived<'user' | 'team' | null>(
    page.data.ownerType === 'user' || page.data.ownerType === 'team' ? page.data.ownerType : null,
  )
  const metricsExecutorType = $derived<'human' | 'bot' | null>(
    page.data.executorType === 'human' || page.data.executorType === 'bot'
      ? page.data.executorType
      : null,
  )
  const metricsFrom = $derived(typeof page.data.from === 'string' ? page.data.from : '2026-01-01')
  const metricsTo = $derived(
    typeof page.data.to === 'string' ? page.data.to : new Date().toISOString().slice(0, 10),
  )
  const metricsMine = $derived(Boolean(page.data.mine))
  const metricsHarness = $derived(typeof page.data.harness === 'string' ? page.data.harness : null)
  const metricsModel = $derived(typeof page.data.model === 'string' ? page.data.model : null)
</script>

{#snippet metricsTopbar()}
  <MetricsTopbarControls
    basePath={metricsBasePath}
    {repoFilter}
    tab={metricsTab}
    granularity={metricsGranularity}
    from={metricsFrom}
    to={metricsTo}
    ownerType={metricsOwnerType}
    executorType={metricsExecutorType}
    mine={metricsMine}
    harness={metricsHarness}
    model={metricsModel}
  />
{/snippet}

<AppShell
  mode={data.mode}
  owner={data.owner}
  workspaceKey={data.workspace?.key ?? null}
  workspaceName={data.workspace?.name ?? null}
  workspaceIcon={data.workspace?.icon ?? null}
  workspaceColor={data.workspace?.color ?? null}
  repoSlug={repoFilter}
  repoRemoteUrl={activeRemote?.remoteUrl ?? null}
  repositories={data.workspace?.gitRemotes ?? []}
  visibility={data.workspace?.visibility ?? null}
  {activeSection}
  flush={activeSection !== 'home'}
  accounts={data.accounts}
  workspaces={data.workspaces}
  userLabel={data.userLabel}
  topbarCenter={activeSection === 'metrics' ? metricsTopbar : undefined}
>
  {@render children()}
</AppShell>
