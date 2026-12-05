<script lang="ts">
  import { ArtifactView } from '@difflab/ui'
  import type { PageData } from './$types.js'

  let { data }: { data: PageData } = $props()
</script>

<ArtifactView
  heading="Reviews"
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
  emptyMessage="No reviews found for this filter."
/>
