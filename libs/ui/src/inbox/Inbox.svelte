<script lang="ts">
  import {
    Select,
    SelectContent,
    SelectIndicator,
    SelectItem,
    SelectItemIndicator,
    SelectItemText,
    SelectTrigger,
    SelectValue,
  } from '@cloudvoyant/helical-svelte'
  import {
    inboxContainerClass,
    inboxDetailColumnClass,
    inboxDetailPaneClass,
    inboxFilterPillVariants,
    inboxListPaneClass,
    inboxRowVariants,
    inboxToolbarClass,
  } from './styles.js'
  import type { InboxFilterMode, InboxItem, InboxProps, InboxSortMode } from './types.js'

  let {
    heading,
    groups,
    selectedId,
    emptyMessage,
    defaultFilter = 'all',
    defaultSort = 'newest',
    listToolbarActions,
    contentTabs,
    contentToolbarActions,
    rightSidebar,
    children,
  }: InboxProps = $props()

  let filterMode = $state<InboxFilterMode>('all')
  let sortMode = $state<InboxSortMode>('newest')

  $effect(() => {
    filterMode = defaultFilter
    sortMode = defaultSort
  })

  const sortItems: ReadonlyArray<{ value: InboxSortMode; label: string }> = [
    { value: 'newest', label: 'Newest' },
    { value: 'oldest', label: 'Oldest' },
    { value: 'title', label: 'Title' },
  ]

  function sortRows(items: readonly InboxItem[], mode: InboxSortMode): InboxItem[] {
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

  const visibleItems = $derived.by((): InboxItem[] => {
    const flattened = groups.flatMap((group) =>
      filterMode === 'active' && group.id === 'completed' ? [] : group.items,
    )
    return sortRows(flattened, sortMode)
  })

  function handleSortChange(details: { value: string[] }) {
    const next = details.value[0]
    if (next === 'newest' || next === 'oldest' || next === 'title') {
      sortMode = next
    }
  }
</script>

<div class={inboxContainerClass} data-slot="inbox">
  <aside class={inboxListPaneClass} aria-label={heading}>
    <div class={inboxToolbarClass} data-testid="inbox-list-toolbar">
      <div class="flex items-center gap-1" role="group" aria-label="Filter items">
        <button
          type="button"
          class={inboxFilterPillVariants({ active: filterMode === 'all' })}
          aria-pressed={filterMode === 'all'}
          onclick={() => (filterMode = 'all')}
        >
          All
        </button>
        <button
          type="button"
          class={inboxFilterPillVariants({ active: filterMode === 'active' })}
          aria-pressed={filterMode === 'active'}
          onclick={() => (filterMode = 'active')}
        >
          Active
        </button>
        {#if listToolbarActions}
          {@render listToolbarActions()}
        {/if}
      </div>

      <Select
        items={[...sortItems]}
        value={[sortMode]}
        size="sm"
        onValueChange={handleSortChange}
        class="w-auto min-w-22"
      >
        <SelectTrigger aria-label="Sort items" class="h-6 gap-1 px-2 text-[11px]">
          <SelectValue placeholder="Sort" />
          <SelectIndicator />
        </SelectTrigger>
        <SelectContent>
          {#each sortItems as item (item.value)}
            <SelectItem {item}>
              <SelectItemText>{item.label}</SelectItemText>
              <SelectItemIndicator />
            </SelectItem>
          {/each}
        </SelectContent>
      </Select>
    </div>

    {#if visibleItems.length === 0}
      <p class="px-3.5 py-4 text-xs text-muted-foreground">{emptyMessage}</p>
    {:else}
      <div class="min-h-0 flex-1 overflow-y-auto">
        {#each visibleItems as item (item.id)}
          <a
            href={item.href}
            class={inboxRowVariants({ selected: item.id === selectedId })}
            aria-current={item.id === selectedId ? 'page' : undefined}
          >
            <div class="truncate">{item.title}</div>
            {#if item.subtitle || item.status}
              <div
                class="mt-1 flex items-center justify-between gap-2 text-[11px] font-normal text-muted-foreground"
              >
                <span class="truncate">{item.subtitle ?? ''}</span>
                {#if item.status}
                  <span class="shrink-0 font-mono text-[10px] uppercase opacity-75">
                    {item.status}
                  </span>
                {/if}
              </div>
            {/if}
          </a>
        {/each}
      </div>
    {/if}
  </aside>

  <div class={inboxDetailColumnClass}>
    <div
      class="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border bg-card/50 pr-2"
      data-testid="inbox-content-toolbar"
    >
      <div class="flex min-w-0 flex-1 items-center overflow-x-auto">
        {#if contentTabs}
          {@render contentTabs()}
        {/if}
      </div>
      {#if contentToolbarActions}
        <div class="flex shrink-0 items-center gap-1">
          {@render contentToolbarActions()}
        </div>
      {/if}
    </div>

    <section class={inboxDetailPaneClass}>
      {@render children()}
    </section>
  </div>

  {#if rightSidebar}
    {@render rightSidebar()}
  {/if}
</div>
