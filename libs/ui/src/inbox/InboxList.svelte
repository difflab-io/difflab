<script lang="ts" generics="T extends InboxItem = InboxItem">
  import InboxListItem from './InboxListItem.svelte'
  import InboxListToolbar from './InboxListToolbar.svelte'
  import type { InboxFilterMode, InboxItem, InboxListProps, InboxSortMode } from './types.js'

  let {
    groups,
    selectedId,
    emptyMessage,
    defaultFilter = 'all',
    defaultSort = 'newest',
    onSelect,
    toolbarActions,
    renderItem,
  }: InboxListProps<T> = $props()

  let filterMode = $state<InboxFilterMode>('all')
  let sortMode = $state<InboxSortMode>('newest')
  let pendingSelectedId = $state<string | null>(null)

  $effect(() => {
    void selectedId
    pendingSelectedId = null
  })

  const activeSelectedId = $derived(pendingSelectedId ?? selectedId)

  $effect(() => {
    filterMode = defaultFilter
    sortMode = defaultSort
  })

  function sortRows(items: readonly T[], mode: InboxSortMode): T[] {
    const copy = [...items]
    if (mode === 'title') {
      copy.sort((a, b) => a.title.localeCompare(b.title))
    } else if (mode === 'oldest') {
      copy.sort((a, b) => (a.sortKey ?? a.id).localeCompare(b.sortKey ?? b.id))
    } else {
      copy.sort((a, b) => (b.sortKey ?? b.id).localeCompare(a.sortKey ?? a.id))
    }
    return copy
  }

  const visibleItems = $derived.by((): T[] => {
    const flattened = groups.flatMap((group) =>
      filterMode === 'active' && group.id === 'completed' ? [] : group.items,
    )
    return sortRows(flattened, sortMode)
  })

  function handleSelect(item: T) {
    if (item.id !== selectedId) {
      pendingSelectedId = item.id
      onSelect?.(item)
    }
  }
</script>

<InboxListToolbar
  {filterMode}
  {sortMode}
  onFilterChange={(mode) => (filterMode = mode)}
  onSortChange={(mode) => (sortMode = mode)}
  actions={toolbarActions}
/>

{#if visibleItems.length === 0}
  <p class="px-3 py-4 text-xs text-muted-foreground">{emptyMessage}</p>
{:else}
  <div class="min-h-0 flex-1 overflow-y-auto">
    {#each visibleItems as item (item.id)}
      {@const isSelected = item.id === activeSelectedId}
      {#if renderItem}
        {@render renderItem(item, isSelected, () => handleSelect(item))}
      {:else}
        <InboxListItem {item} selected={isSelected} onSelect={() => handleSelect(item)} />
      {/if}
    {/each}
  </div>
{/if}
