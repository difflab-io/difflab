import type { Snippet } from 'svelte'

// Types -----------------------------------------------------------------------
/** Status filter modes available in the inbox list toolbar. */
export type InboxFilterMode = 'all' | 'active'

/** Sort orders available in the inbox list toolbar. */
export type InboxSortMode = 'newest' | 'oldest' | 'title'

/** One selectable row inside an `InboxList`. */
export type InboxItem = {
  readonly id: string
  readonly title: string
  readonly subtitle?: string | null
  readonly status?: string | null
  readonly href: string
  readonly sortKey?: string | null
}

/** Named group of `InboxItem` rows (for example `Active` and `Completed`). */
export type InboxGroup<T extends InboxItem = InboxItem> = {
  readonly id: string
  readonly label: string
  readonly items: readonly T[]
}

/** Props for `InboxLayout`, which mounts the collapsible/resizable list rail beside a detail outlet. */
export type InboxLayoutProps = {
  readonly heading: string
  readonly defaultListWidth?: number
  readonly list: Snippet
  readonly children: Snippet
}

/** Props for `InboxList`, which renders toolbar filters/sort and selectable rows. */
export type InboxListProps<T extends InboxItem = InboxItem> = {
  readonly groups: readonly InboxGroup<T>[]
  readonly selectedId: string | null
  readonly emptyMessage: string
  readonly defaultFilter?: InboxFilterMode
  readonly defaultSort?: InboxSortMode
  readonly onSelect?: (item: T) => void
  readonly toolbarActions?: Snippet
  readonly renderItem?: Snippet<[T, boolean, () => void]>
}

/** Props for `InboxListToolbar`. */
export type InboxListToolbarProps = {
  readonly filterMode: InboxFilterMode
  readonly sortMode: InboxSortMode
  readonly onFilterChange: (mode: InboxFilterMode) => void
  readonly onSortChange: (mode: InboxSortMode) => void
  readonly actions?: Snippet
}

/** Props for `InboxListItem`. */
export type InboxListItemProps = {
  readonly item: InboxItem
  readonly selected: boolean
  readonly onSelect?: (item: InboxItem) => void
}

/** Props for `InboxContentToolbar`. */
export type InboxContentToolbarProps = {
  readonly tabs?: Snippet
  readonly actions?: Snippet
}

/** Props for `InboxDetail`, rendered inside an `InboxLayout` outlet. */
export type InboxDetailProps = {
  readonly contentTabs?: Snippet
  readonly contentToolbarActions?: Snippet
  readonly rightSidebar?: Snippet
  readonly children: Snippet
}
