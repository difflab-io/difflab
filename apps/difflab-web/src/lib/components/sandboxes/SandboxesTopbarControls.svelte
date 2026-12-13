<script lang="ts">
  import { goto } from '$app/navigation'
  import { Activity, SlidersHorizontal } from 'lucide-svelte'
  import { sandboxesStyles } from './styles.js'

  type Props = {
    basePath: string
    tab: 'active' | 'config'
  }

  let { basePath, tab }: Props = $props()

  function buildTabUrl(nextTab: 'active' | 'config'): string {
    const params = new URLSearchParams()
    params.set('tab', nextTab)
    return `${basePath}?${params.toString()}`
  }
</script>

<div class={sandboxesStyles.segmented} role="tablist" aria-label="Sandboxes views">
  <button
    type="button"
    role="tab"
    aria-selected={tab === 'active'}
    class={`inline-flex items-center gap-1 ${tab === 'active' ? sandboxesStyles.segmentedItemActive : sandboxesStyles.segmentedItem}`}
    onclick={() => void goto(buildTabUrl('active'), { replaceState: true, noScroll: true })}
  >
    <Activity class="size-3" aria-hidden="true" />
    Active
  </button>
  <button
    type="button"
    role="tab"
    aria-selected={tab === 'config'}
    class={`inline-flex items-center gap-1 ${tab === 'config' ? sandboxesStyles.segmentedItemActive : sandboxesStyles.segmentedItem}`}
    onclick={() => void goto(buildTabUrl('config'), { replaceState: true, noScroll: true })}
  >
    <SlidersHorizontal class="size-3" aria-hidden="true" />
    Sandbox Config
  </button>
</div>
