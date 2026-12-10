<script lang="ts">
  import { X } from 'lucide-svelte'
  import { inboxStyles } from '../inbox/styles.js'

  let {
    openTabs,
    activeTabPath,
    primaryPath,
    onActivate,
    onClose,
  }: {
    openTabs: readonly string[]
    activeTabPath: string | null
    primaryPath: string | null
    onActivate: (path: string) => void
    onClose: (path: string) => void
  } = $props()

  function tabLabel(relativePath: string): string {
    const parts = relativePath.split('/')
    return parts[parts.length - 1] ?? relativePath
  }
</script>

{#each openTabs as tabPath (tabPath)}
  {@const isActive = tabPath === activeTabPath}
  {@const isPrimary = tabPath === primaryPath}
  <div
    class="inline-flex h-full shrink-0 items-stretch border-r border-border {isActive
      ? 'bg-background'
      : ''}"
  >
    <button
      type="button"
      class={inboxStyles.fileTab({ active: isActive })}
      title={tabPath}
      aria-current={isActive ? 'page' : undefined}
      onclick={() => onActivate(tabPath)}
    >
      <span>{tabLabel(tabPath)}</span>
    </button>
    {#if !isPrimary}
      <button
        type="button"
        class="mr-1 inline-flex size-4 self-center items-center justify-center rounded-none text-muted-foreground hover:bg-accent hover:text-foreground"
        aria-label={`Close ${tabPath}`}
        onclick={() => onClose(tabPath)}
      >
        <X class="size-2.5" aria-hidden="true" />
      </button>
    {/if}
  </div>
{/each}
