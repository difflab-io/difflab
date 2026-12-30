<script lang="ts">
  import { ArtifactDetailPresenter, FlowDetail } from '$lib/components/index.js'
  import type { PageData } from './$types.js'

  let { data }: { data: PageData } = $props()

  const presenter = new ArtifactDetailPresenter('FLOW.md', () => ({
    selected: data.selected,
    files: data.files,
  }))

  $effect(() => presenter.sync())
</script>

<FlowDetail
  detail={presenter.detail}
  emptyMessage="No flows found for this filter."
  onOpenTab={(path) => presenter.openTab(path)}
  onActivateTab={(path) => presenter.activateTab(path)}
  onCloseTab={(path) => presenter.closeTab(path)}
/>
