import type { Snippet } from 'svelte'

// Types -----------------------------------------------------------------------
/** Supported severity levels for structured log entries rendered by `LogsWidget`. */
export type LogWidgetLevel = 'info' | 'warn' | 'error'

/** Overall log format summary badge displayed by `LogsWidget`. */
export type LogWidgetFormat = 'jsonl' | 'plain' | 'mixed' | 'empty'

/** One presentation-ready log row rendered inside `LogsWidget`. */
export type LogWidgetEntry =
  | {
      readonly kind: 'jsonl'
      readonly ts: string
      readonly displayTime: string
      readonly msg: string
      readonly level?: LogWidgetLevel
      readonly event?: string
      readonly phase?: string
    }
  | {
      readonly kind: 'plain'
      readonly raw: string
    }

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
  readonly entries: ReadonlyArray<LogWidgetEntry>
  readonly format?: LogWidgetFormat
  readonly sourcePath?: string | null
  readonly emptyMessage?: string
}
