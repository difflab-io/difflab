<script lang="ts">
  import { Row } from '@cloudvoyant/helical-svelte'
  import { X } from 'lucide-svelte'
  import type { WidgetMenuProps } from './types.js'
  import { WidgetService, getWidgetService } from './widget-service.svelte.js'

  let { widgets, disabled = false }: WidgetMenuProps = $props()

  const service = getWidgetService() ?? new WidgetService()
  const list = $derived(widgets ?? service.widgets)
  const activeId = $derived(service.resolveActiveId(list))
</script>

<Row
  data-testid="inbox-widget-actions"
  style={service.open ? `width: ${service.width}px` : undefined}
  class="h-full items-stretch justify-between border-l border-border {!service.resizing
    ? 'transition-[width] duration-150 ease-linear'
    : ''}"
>
  <Row class="h-full items-stretch">
    {#each list as widget (widget.id)}
      {@const isActive = !disabled && service.open && activeId === widget.id}
      <button
        type="button"
        data-testid={`widget-trigger-${widget.id}`}
        aria-label={widget.label}
        title={widget.label}
        aria-pressed={isActive}
        {disabled}
        class="inline-flex h-full w-8 items-center justify-center transition-colors {disabled
          ? 'text-muted-foreground opacity-60'
          : isActive
            ? 'bg-accent/70 text-accent-foreground'
            : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'}"
        onclick={() => service.toggle(widget.id)}
      >
        {@render widget.icon()}
      </button>
    {/each}
  </Row>

  {#if !disabled && service.open}
    <button
      type="button"
      data-testid="close-widget-sidebar"
      aria-label="Close widget sidebar"
      title="Close widgets"
      class="inline-flex h-full w-8 shrink-0 items-center justify-center text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
      onclick={() => service.close()}
    >
      <X class="size-3.5" aria-hidden="true" />
    </button>
  {/if}
</Row>
