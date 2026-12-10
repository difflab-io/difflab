<script lang="ts">
  import { ReviewDetail } from '$lib/components/index.js'
  import type { PageData } from './$types.js'

  let { data }: { data: PageData } = $props()
</script>

<ReviewDetail
  selected={data.selected}
  files={data.files}
  emptyMessage="No reviews found for this filter."
/>
