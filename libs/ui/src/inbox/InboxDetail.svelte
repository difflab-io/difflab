<script lang="ts">
  import { Col, Row } from '@cloudvoyant/helical-svelte'
  import { Menu } from 'lucide-svelte'
  import { getInboxContext } from './context.js'
  import { inboxStyles } from './styles.js'
  import type { InboxDetailProps } from './types.js'

  let { contentTabs, contentToolbarActions, rightSidebar, children }: InboxDetailProps = $props()

  const inbox = getInboxContext()
  const listOpen = $derived(inbox?.listOpen ?? true)
</script>

<Col class={inboxStyles.detailColumn}>
  <Row
    class="h-8 shrink-0 items-stretch justify-between border-b border-border bg-sidebar select-none"
    data-testid="inbox-content-toolbar"
  >
    <Row
      class="min-w-0 flex-1 items-stretch overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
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
    </Row>

    {#if contentToolbarActions}
      <Row class="shrink-0 items-stretch">
        {@render contentToolbarActions()}
      </Row>
    {/if}
  </Row>

  <section class={inboxStyles.detailPane}>
    {@render children()}
  </section>
</Col>

{#if rightSidebar}
  {@render rightSidebar()}
{/if}
