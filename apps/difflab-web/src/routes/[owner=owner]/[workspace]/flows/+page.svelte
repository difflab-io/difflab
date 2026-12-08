<script lang="ts">
  import { ArtifactDetail } from '$lib/components/index.js'
  import type { PageData } from './$types.js'

  let { data }: { data: PageData } = $props()
</script>

<ArtifactDetail
  heading="Flows"
  selected={data.selected}
  files={data.files}
  emptyMessage="No flows found for this filter."
/>
