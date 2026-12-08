<script lang="ts">
  import { page } from '$app/state'
  import { AppShell, type ShellSection } from '$lib/components/index.js'
  import type { Snippet } from 'svelte'
  import type { LayoutData } from './$types.js'

  let { data, children }: { data: LayoutData; children: Snippet } = $props()

  const activeSection = $derived.by((): ShellSection => {
    const segments = page.url.pathname.split('/').filter(Boolean)
    const section = segments[2]
    if (section === 'plans') return 'plans'
    if (section === 'flows') return 'flows'
    if (section === 'reviews') return 'reviews'
    return 'home'
  })

  const repoFilter = $derived(page.url.searchParams.get('repoFilter'))
  const activeRemote = $derived(
    repoFilter
      ? (data.workspace?.gitRemotes.find((remote) => remote.slug === repoFilter) ?? null)
      : null,
  )
</script>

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
>
  {@render children()}
</AppShell>
