import { getContext, setContext } from 'svelte'
import type { WidgetRegistration } from './types.js'

// Constants -------------------------------------------------------------------
const WIDGET_SERVICE_KEY = Symbol('difflab-widget-service')

// API -------------------------------------------------------------------------
/** Subtree-scoped reactive service coordinating registered widgets, menu, and sidebar geometry. */
export class WidgetService {
  widgets = $state<readonly WidgetRegistration[]>([])
  open = $state(false)
  width = $state(280)
  resizing = $state(false)
  activeWidgetId = $state<string>('')

  /** Initializes a widget service with an optional default active widget and width. */
  constructor(options?: { defaultWidgetId?: string; defaultWidth?: number }) {
    if (options?.defaultWidgetId) this.activeWidgetId = options.defaultWidgetId
    if (options?.defaultWidth) this.width = options.defaultWidth
  }

  /** Replaces the active list of registered widgets for the current view. */
  setWidgets(next: readonly WidgetRegistration[]): void {
    this.widgets = next
  }

  /** Registers or updates one widget by ID and returns an unregister callback. */
  register(widget: WidgetRegistration): () => void {
    const idx = this.widgets.findIndex((item) => item.id === widget.id)
    if (idx >= 0) {
      this.widgets = this.widgets.map((item, i) => (i === idx ? widget : item))
    } else {
      this.widgets = [...this.widgets, widget]
    }
    return () => {
      this.widgets = this.widgets.filter((item) => item.id !== widget.id)
    }
  }

  /** Resolves the active widget ID against the provided or registered widgets. */
  resolveActiveId(list: readonly WidgetRegistration[] = this.widgets): string {
    return list.some((w) => w.id === this.activeWidgetId)
      ? this.activeWidgetId
      : (list[0]?.id ?? '')
  }

  /** Resolves the active registered widget descriptor. */
  resolveActive(list: readonly WidgetRegistration[] = this.widgets): WidgetRegistration | null {
    const id = this.resolveActiveId(list)
    return list.find((w) => w.id === id) ?? list[0] ?? null
  }

  /** Opens the requested widget, or closes the sidebar if that widget is already open. */
  toggle(id: string): void {
    if (this.open && this.activeWidgetId === id) {
      this.open = false
      return
    }
    this.activeWidgetId = id
    this.open = true
  }

  /** Closes the right widget sidebar. */
  close(): void {
    this.open = false
  }

  /** Updates the synced right widget sidebar width. */
  setWidth(next: number): void {
    this.width = Math.max(200, Math.min(460, next))
  }

  /** Tracks whether the user is actively resizing the widget sidebar. */
  setResizing(next: boolean): void {
    this.resizing = next
  }
}

/** Provides a `WidgetService` instance to a component subtree. */
export function setWidgetService(service: WidgetService): void {
  setContext(WIDGET_SERVICE_KEY, service)
}

/** Reads the nearest ancestor `WidgetService`, if present. */
export function getWidgetService(): WidgetService | null {
  return getContext<WidgetService | undefined>(WIDGET_SERVICE_KEY) ?? null
}
