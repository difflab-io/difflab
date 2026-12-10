import { getContext, setContext, type Snippet } from 'svelte'

// Constants -------------------------------------------------------------------
const WIDGET_SERVICE_KEY = Symbol('difflab-widget-service')

// Types -----------------------------------------------------------------------
/** Descriptor for one widget button rendered by `WidgetMenu`. */
export type WidgetMenuItem = {
  readonly id: string
  readonly label: string
  readonly badge?: number | null
}

/** Props for `WidgetMenu`. */
export type WidgetMenuProps = {
  readonly widgets: readonly WidgetMenuItem[]
  readonly disabled?: boolean
  readonly icon: Snippet<[WidgetMenuItem]>
}

/** Props for `WidgetContent`. */
export type WidgetContentProps = {
  readonly widgets: readonly WidgetMenuItem[]
  readonly children: Snippet<[string]>
}

// API -------------------------------------------------------------------------
/** Subtree-scoped reactive service coordinating right-docked widget menu and sidebar geometry. */
export class WidgetService {
  open = $state(false)
  width = $state(280)
  resizing = $state(false)
  activeWidgetId = $state<string>('')

  /** Initializes a widget service with an optional default active widget and width. */
  constructor(options?: { defaultWidgetId?: string; defaultWidth?: number }) {
    if (options?.defaultWidgetId) this.activeWidgetId = options.defaultWidgetId
    if (options?.defaultWidth) this.width = options.defaultWidth
  }

  /** Resolves the active widget ID against the currently available widgets. */
  resolveActiveId(widgets: readonly WidgetMenuItem[]): string {
    return widgets.some((w) => w.id === this.activeWidgetId)
      ? this.activeWidgetId
      : (widgets[0]?.id ?? '')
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
