<script lang="ts">
  import { AppShell, ArtifactView } from '$lib/components/index.js'
  import type { PageData } from './$types.js'

  let { data }: { data: PageData } = $props()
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
  <ArtifactView
    heading="Reviews"
    emptyMessage="No reviews yet."
    mode={data.mode}
    authorFilter={data.authorFilter}
    mineHref={data.mineHref}
    allHref={data.allHref}
    items={data.items}
    selectedId={data.selectedId}
    selectedTitle={data.selectedTitle}
    selectedStatus={data.selectedStatus}
    selectedRepoSlug={data.selectedRepoSlug}
    files={data.files}
  />
</AppShell>
