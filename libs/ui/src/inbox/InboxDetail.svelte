<script lang="ts">
  import { Menu } from 'lucide-svelte'
  import { getInboxContext } from './context.js'
  import { inboxStyles } from './styles.js'
  import type { InboxDetailProps } from './types.js'

  let { contentTabs, contentToolbarActions, rightSidebar, children }: InboxDetailProps = $props()

  const inbox = getInboxContext()
  const listOpen = $derived(inbox?.listOpen ?? true)
</script>

<div class={inboxStyles.detailColumn}>
  <div
    class="flex h-8 shrink-0 items-stretch justify-between border-b border-border bg-sidebar select-none"
    data-testid="inbox-content-toolbar"
  >
    <div
      class="flex min-w-0 flex-1 items-stretch overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {#if inbox}
        <button
          type="button"
          data-testid="toggle-inbox-list"
          aria-label={listOpen ? 'Collapse list pane' : 'Expand list pane'}
          title={listOpen ? 'Hide list' : 'Show list'}
          aria-pressed={listOpen}
          class="inline-flex h-full w-8 shrink-0 items-center justify-center border-r border-border transition-colors {listOpen
            ? 'text-foreground hover:bg-accent/60'
            : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'}"
          onclick={() => inbox.toggleList()}
        >
          <Menu class="size-3.5" aria-hidden="true" />
        </button>
      {/if}

      {#if contentTabs}
        {@render contentTabs()}
      {/if}
    </div>

    {#if contentToolbarActions}
      <div class="flex shrink-0 items-stretch">
        {@render contentToolbarActions()}
      </div>
    {/if}
  </div>

  <section class={inboxStyles.detailPane}>
    {@render children()}
  </section>
</div>

{#if rightSidebar}
  {@render rightSidebar()}
{/if}
