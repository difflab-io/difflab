import type { Snippet } from 'svelte'

// Types -----------------------------------------------------------------------
/** Built-in icon keys for right-sidebar widget tabs. */
export type WidgetIconKind = 'explorer' | 'logs'

/** Descriptor for an app-specific widget available in the right widget sidebar. */
export type WidgetDefinition = {
  readonly id: string
  readonly label: string
  readonly icon: WidgetIconKind
  readonly badge?: number | null
}

/** Hierarchical file-tree node used by `FileExplorerWidget`. */
export type FileExplorerNode = {
  readonly name: string
  readonly path: string
  readonly kind: 'dir' | 'file'
  readonly children?: FileExplorerNode[]
}

/** Props for `WidgetSidebar`. */
export type WidgetSidebarProps = {
  readonly open: boolean
  readonly widgets: ReadonlyArray<WidgetDefinition>
  readonly activeWidgetId: string
  readonly onSelectWidget: (id: string) => void
  readonly onClose: () => void
  readonly defaultWidth?: number
  readonly children: Snippet<[string]>
}

/** Props for `FileExplorerWidget`. */
export type FileExplorerWidgetProps = {
  readonly paths: ReadonlyArray<string>
  readonly activePath: string | null
  readonly rootLabel?: string | null
  readonly emptyMessage?: string
  readonly onSelect: (path: string) => void
}

/** Props for `LogsWidget`. */
export type LogsWidgetProps = {
  readonly content: string | null
  readonly sourcePath?: string | null
  readonly emptyMessage?: string
}
