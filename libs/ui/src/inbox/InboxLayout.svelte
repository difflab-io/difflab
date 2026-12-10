<script lang="ts">
  import { Row } from '@cloudvoyant/helical-svelte'
  import { setInboxContext } from './context.js'
  import { inboxStyles } from './styles.js'
  import type { InboxLayoutProps } from './types.js'

  let { heading, defaultListWidth = 272, list, children }: InboxLayoutProps = $props()

  let listOpen = $state(true)
  let listWidth = $state(272)
  let resizingList = $state(false)

  $effect(() => {
    listWidth = defaultListWidth
  })

  setInboxContext({
    get listOpen() {
      return listOpen
    },
    toggleList() {
      listOpen = !listOpen
    },
  })

  function startListResize(event: PointerEvent) {
    event.preventDefault()
    const startX = event.clientX
    const startWidth = listWidth
    resizingList = true

    function onMove(moveEvent: PointerEvent) {
      const delta = moveEvent.clientX - startX
      listWidth = Math.max(200, Math.min(440, startWidth + delta))
    }

    function onUp() {
      resizingList = false
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }
</script>

<Row class={inboxStyles.container} data-slot="inbox">
  <aside
    class="{inboxStyles.listPane} {listOpen ? 'border-r border-border' : ''} {!resizingList
      ? 'transition-[width] duration-150 ease-linear'
      : ''}"
    style="width: {listOpen ? `${listWidth}px` : '0px'}"
    aria-label={heading}
    aria-hidden={!listOpen}
    inert={!listOpen ? true : undefined}
  >
    {#if listOpen}
      {@render list()}

      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize list pane"
        class="absolute top-0 right-0 z-10 h-full w-1 cursor-col-resize hover:bg-ring/40"
        onpointerdown={startListResize}
      ></div>
    {/if}
  </aside>

  {@render children()}
</Row>
