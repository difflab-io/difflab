<script lang="ts">
  import { FlowDetail } from '$lib/components/index.js'
  import type { PageData } from './$types.js'

  let { data }: { data: PageData } = $props()
</script>

<FlowDetail
  selected={data.selected}
  files={data.files}
  emptyMessage="No flows found for this filter."
/>
