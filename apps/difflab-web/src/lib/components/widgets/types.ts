// Types -----------------------------------------------------------------------
/** Hierarchical file-tree node used by `FileExplorerWidget`. */
export type FileExplorerNode = {
  readonly name: string
  readonly path: string
  readonly kind: 'dir' | 'file'
  readonly children?: FileExplorerNode[]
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
