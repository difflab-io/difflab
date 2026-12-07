<script lang="ts">
  import { FolderTree, ScrollText, X } from 'lucide-svelte'
  import { widgetStyles } from './styles.js'
  import type { WidgetIconKind, WidgetSidebarProps } from './types.js'

  let {
    open,
    widgets,
    activeWidgetId,
    onSelectWidget,
    onClose,
    defaultWidth = 280,
    children,
  }: WidgetSidebarProps = $props()

  let width = $state(280)
  let resizing = $state(false)

  $effect(() => {
    width = defaultWidth
  })

  const activeWidget = $derived(widgets.find((w) => w.id === activeWidgetId) ?? widgets[0] ?? null)

  function startResize(event: PointerEvent) {
    event.preventDefault()
    const startX = event.clientX
    const startWidth = width
    resizing = true

    function onMove(moveEvent: PointerEvent) {
      const delta = startX - moveEvent.clientX
      width = Math.max(200, Math.min(460, startWidth + delta))
    }

    function onUp() {
      resizing = false
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }
</script>

{#snippet widgetIcon(kind: WidgetIconKind)}
  {#if kind === 'explorer'}
    <FolderTree class="size-3.5 shrink-0" aria-hidden="true" />
  {:else}
    <ScrollText class="size-3.5 shrink-0" aria-hidden="true" />
  {/if}
{/snippet}

<aside
  data-testid="widget-sidebar"
  aria-label={activeWidget ? `${activeWidget.label} widget` : 'Widgets'}
  aria-hidden={!open}
  inert={!open ? true : undefined}
  style="width: {open ? `${width}px` : '0px'}"
  class="{widgetStyles.dockContainer} {open ? 'border-l border-border' : ''} {!resizing
    ? 'transition-[width] duration-150 ease-linear'
    : ''}"
>
  {#if open}
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize widget sidebar"
      class="absolute top-0 left-0 z-10 h-full w-1 cursor-col-resize hover:bg-ring/40"
      onpointerdown={startResize}
    ></div>

    <div class={widgetStyles.header}>
      <div class="flex min-w-0 items-center gap-0.5">
        {#if widgets.length > 1}
          {#each widgets as widget (widget.id)}
            <button
              type="button"
              class={widgetStyles.switcher({ active: widget.id === activeWidget?.id })}
              aria-label={widget.label}
              title={widget.label}
              aria-pressed={widget.id === activeWidget?.id}
              onclick={() => onSelectWidget(widget.id)}
            >
              {@render widgetIcon(widget.icon)}
            </button>
          {/each}
        {:else if activeWidget}
          <span
            class="inline-flex size-6 items-center justify-center text-muted-foreground"
            title={activeWidget.label}
            aria-label={activeWidget.label}
          >
            {@render widgetIcon(activeWidget.icon)}
          </span>
        {/if}
      </div>

      <button
        type="button"
        class="inline-flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
        aria-label="Close widget sidebar"
        title="Close widgets"
        onclick={onClose}
      >
        <X class="size-3.5" aria-hidden="true" />
      </button>
    </div>

    <div class="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto">
      {#if activeWidget}
        {@render children(activeWidget.id)}
      {/if}
    </div>
  {/if}
</aside>
