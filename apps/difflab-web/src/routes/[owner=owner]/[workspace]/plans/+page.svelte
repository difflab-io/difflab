<script lang="ts">
  import { PlanDetail } from '$lib/components/index.js'
  import type { PageData } from './$types.js'

  let { data }: { data: PageData } = $props()
</script>

<PlanDetail
  selected={data.selected}
  files={data.files}
  emptyMessage="No plans found for this filter."
/>
