<script lang="ts">
  import { page } from '$app/state'
  import { InboxLayout, InboxList, WidgetService, setWidgetService } from '@difflab/ui'
  import {
    AppShell,
    AuthorFilterPills,
    FlowListItem,
    groupArtifactItems,
    resolveSelectedArtifactId,
  } from '$lib/components/index.js'
  import type { Snippet } from 'svelte'
  import type { LayoutData } from './$types.js'

  let { data, children }: { data: LayoutData; children: Snippet } = $props()

  setWidgetService(new WidgetService({ defaultWidgetId: 'logs' }))

  const groups = $derived(groupArtifactItems(data.items))
  const selectedId = $derived(
    resolveSelectedArtifactId(data.items, page.params.slug, page.url.searchParams),
  )
</script>

<AppShell
  flush
  mode={data.mode}
  owner={data.owner}
  activeSection="flows"
  accounts={data.accounts}
  workspaces={data.workspaces}
  userLabel={data.userLabel}
>
  <InboxLayout heading="Flows">
    {#snippet list()}
      <InboxList {groups} {selectedId} emptyMessage="No flows yet.">
        {#snippet toolbarActions()}
          <AuthorFilterPills
            mode={data.mode}
            authorFilter={data.authorFilter}
            mineHref={data.mineHref}
            allHref={data.allHref}
          />
        {/snippet}
        {#snippet renderItem(row, selected, onSelect)}
          <FlowListItem {row} {selected} {onSelect} />
        {/snippet}
      </InboxList>
    {/snippet}

    {@render children()}
  </InboxLayout>
</AppShell>
