<script lang="ts">
  import {
    WidgetService,
    getWidgetService,
    type WidgetContentProps,
  } from './widget-service.svelte.js'

  let { widgets, children }: WidgetContentProps = $props()

  const service = getWidgetService() ?? new WidgetService()
  const activeId = $derived(service.resolveActiveId(widgets))
  const activeWidget = $derived(widgets.find((w) => w.id === activeId) ?? widgets[0] ?? null)

  function startResize(event: PointerEvent) {
    event.preventDefault()
    const startX = event.clientX
    const startWidth = service.width
    service.setResizing(true)

    function onMove(moveEvent: PointerEvent) {
      const delta = startX - moveEvent.clientX
      service.setWidth(startWidth + delta)
    }

    function onUp() {
      service.setResizing(false)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }
</script>

<aside
  data-testid="widget-sidebar"
  aria-label={activeWidget ? `${activeWidget.label} widget` : 'Widgets'}
  aria-hidden={!service.open}
  inert={!service.open ? true : undefined}
  style="width: {service.open ? `${service.width}px` : '0px'}"
  class="relative flex h-full min-h-0 shrink-0 flex-col overflow-hidden bg-sidebar text-sidebar-foreground {service.open
    ? 'border-l border-border'
    : ''} {!service.resizing ? 'transition-[width] duration-150 ease-linear' : ''}"
>
  {#if service.open}
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize widget sidebar"
      class="absolute top-0 left-0 z-10 h-full w-1 cursor-col-resize hover:bg-ring/40"
      onpointerdown={startResize}
    ></div>

    <div class="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto">
      {#if activeWidget}
        {@render children(activeWidget.id)}
      {/if}
    </div>
  {/if}
</aside>
