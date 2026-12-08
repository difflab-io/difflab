<script lang="ts">
  import { ArtifactInboxLayout } from '$lib/components/index.js'
  import type { Snippet } from 'svelte'
  import type { LayoutData } from './$types.js'

  let { data, children }: { data: LayoutData; children: Snippet } = $props()
</script>

<ArtifactInboxLayout
  heading="Reviews"
  mode={data.mode}
  authorFilter={data.authorFilter}
  mineHref={data.mineHref}
  allHref={data.allHref}
  items={data.items}
  emptyMessage="No reviews found for this filter."
>
  {@render children()}
</ArtifactInboxLayout>
