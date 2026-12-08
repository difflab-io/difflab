import type { Snippet } from 'svelte'

// Types -----------------------------------------------------------------------
/** Status filter modes available in the inbox list toolbar. */
export type InboxFilterMode = 'all' | 'active'

/** Sort orders available in the inbox list toolbar. */
export type InboxSortMode = 'newest' | 'oldest' | 'title'

/** One selectable row inside an `Inbox` list. */
export type InboxItem = {
  readonly id: string
  readonly title: string
  readonly subtitle?: string | null
  readonly status?: string | null
  readonly href: string
  readonly sortKey?: string | null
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
  readonly groups: readonly InboxGroup[]
  readonly selectedId: string | null
  readonly emptyMessage: string
  readonly defaultFilter?: InboxFilterMode
  readonly defaultSort?: InboxSortMode
  readonly onSelect?: (item: InboxItem) => void
  readonly listToolbarActions?: Snippet
  readonly children: Snippet
}

/** Props for `InboxDetail`, rendered inside an `Inbox` outlet. */
export type InboxDetailProps = {
  readonly contentTabs?: Snippet
  readonly contentToolbarActions?: Snippet
  readonly rightSidebar?: Snippet
  readonly children: Snippet
}
