<script lang="ts">
  import { InboxListItem } from '@difflab/ui'
  import type { ArtifactInboxRow } from '../artifacts/index.js'

  let {
    row,
    selected,
    onSelect,
  }: {
    row: ArtifactInboxRow
    selected: boolean
    onSelect: () => void
  } = $props()
</script>

<InboxListItem item={row} {selected} {onSelect} />
