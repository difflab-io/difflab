<script lang="ts">
  import { widgetDockContainerClass, widgetHeaderClass, widgetSwitcherVariants } from './styles.js'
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
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.75"
      stroke-linecap="round"
      stroke-linejoin="round"
      class="size-3.5 shrink-0"
      aria-hidden="true"
    >
      <path
        d="M20 10a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1h-2.5a1 1 0 0 1-.8-.4l-.9-1.2A1 1 0 0 0 15 3h-2a1 1 0 0 0-1 1v5a1 1 0 0 0 1 1Z"
      />
      <path
        d="M20 21a1 1 0 0 0 1-1v-3a1 1 0 0 0-1-1h-2.9a1 1 0 0 1-.88-.55l-.42-.85a1 1 0 0 0-.92-.6H13a1 1 0 0 0-1 1v5a1 1 0 0 0 1 1Z"
      />
      <path d="M3 5a2 2 0 0 0 2 2h3" />
      <path d="M3 3v13a2 2 0 0 0 2 2h3" />
    </svg>
  {:else}
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.75"
      stroke-linecap="round"
      stroke-linejoin="round"
      class="size-3.5 shrink-0"
      aria-hidden="true"
    >
      <path d="M15 12h-5" />
      <path d="M15 8h-5" />
      <path d="M19 17V5a2 2 0 0 0-2-2H4" />
      <path
        d="M8 21h12a2 2 0 0 0 2-2v-1a1 1 0 0 0-1-1H11a1 1 0 0 0-1 1v1a2 2 0 1 1-4 0V5a2 2 0 1 0-4 0v2a1 1 0 0 0 1 1h3"
      />
    </svg>
  {/if}
{/snippet}

<aside
  data-testid="widget-sidebar"
  aria-label={activeWidget ? `${activeWidget.label} widget` : 'Widgets'}
  aria-hidden={!open}
  inert={!open ? true : undefined}
  style="width: {open ? `${width}px` : '0px'}"
  class="{widgetDockContainerClass} {open ? 'border-l border-border' : ''} {!resizing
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

    <div class={widgetHeaderClass}>
      <div class="flex min-w-0 items-center gap-0.5">
        {#if widgets.length > 1}
          {#each widgets as widget (widget.id)}
            <button
              type="button"
              class={widgetSwitcherVariants({ active: widget.id === activeWidget?.id })}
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
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          class="size-3.5"
          aria-hidden="true"
        >
          <path d="M18 6 6 18" />
          <path d="m6 6 12 12" />
        </svg>
      </button>
    </div>

    <div class="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto">
      {#if activeWidget}
        {@render children(activeWidget.id)}
      {/if}
    </div>
  {/if}
</aside>
