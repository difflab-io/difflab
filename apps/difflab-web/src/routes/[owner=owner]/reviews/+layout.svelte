<script lang="ts">
  import { AppShell, ArtifactInboxLayout } from '$lib/components/index.js'
  import type { Snippet } from 'svelte'
  import type { LayoutData } from './$types.js'

  let { data, children }: { data: LayoutData; children: Snippet } = $props()
</script>

<AppShell
  flush
  mode={data.mode}
  owner={data.owner}
  activeSection="reviews"
  accounts={data.accounts}
  workspaces={data.workspaces}
  userLabel={data.userLabel}
>
  <ArtifactInboxLayout
    heading="Reviews"
    emptyMessage="No reviews yet."
    mode={data.mode}
    authorFilter={data.authorFilter}
    mineHref={data.mineHref}
    allHref={data.allHref}
    items={data.items}
  >
    {@render children()}
  </ArtifactInboxLayout>
</AppShell>
