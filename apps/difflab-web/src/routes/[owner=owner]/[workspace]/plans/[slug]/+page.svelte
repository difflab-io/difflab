<script lang="ts">
  import { ArtifactDetailPresenter, PlanDetail } from '$lib/components/index.js'
  import type { PageData } from './$types.js'

  let { data }: { data: PageData } = $props()

  const presenter = new ArtifactDetailPresenter('PLAN.md', () => ({
    selected: data.selected,
    files: data.files,
  }))

  $effect(() => presenter.sync())
</script>

<PlanDetail
  detail={presenter.detail}
  emptyMessage="No plans found for this filter."
  onOpenTab={(path) => presenter.openTab(path)}
  onActivateTab={(path) => presenter.activateTab(path)}
  onCloseTab={(path) => presenter.closeTab(path)}
/>
