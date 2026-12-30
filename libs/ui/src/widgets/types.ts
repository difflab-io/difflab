import type { Snippet } from 'svelte'
import type { LogEntryLevel, ParsedDisplayLogEntry } from 'utils/logs'

// Types -----------------------------------------------------------------------
/** Supported severity levels for structured JSONL log entries rendered by `LogsWidget`. */
export type { LogEntryLevel }

/** One parsed row rendered inside `LogsWidget` (structured JSONL or legacy plain-text fallback). */
export type ParsedLogWidgetEntry = ParsedDisplayLogEntry
/** Registered widget descriptor rendered in `WidgetMenu` and `WidgetContent`. */
export type WidgetRegistration = {
  readonly id: string
  readonly label: string
  readonly badge?: number | null
  readonly icon: Snippet
  readonly content?: Snippet
}

/** Props for `WidgetMenu`. */
export type WidgetMenuProps = {
  readonly widgets?: readonly WidgetRegistration[]
  readonly disabled?: boolean
}

/** Props for `WidgetContent`. */
export type WidgetContentProps = {
  readonly widgets?: readonly WidgetRegistration[]
}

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
