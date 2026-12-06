import type { Snippet } from 'svelte'

// Types -----------------------------------------------------------------------
/** One selectable row inside an `Inbox` group. */
export type InboxItem = {
  readonly id: string
  readonly title: string
  readonly subtitle?: string | null
  readonly status?: string | null
  readonly href: string
}

/** Named group of `InboxItem` rows (for example `Active` and `Completed`). */
export type InboxGroup = {
  readonly id: string
  readonly label: string
  readonly items: readonly InboxItem[]
}

/** Props for `Inbox`. */
export type InboxProps = {
  readonly heading: string
  readonly searchPlaceholder?: string
  readonly groups: readonly InboxGroup[]
  readonly selectedId: string | null
  readonly emptyMessage: string
  readonly headerActions?: Snippet
  readonly children: Snippet
}
