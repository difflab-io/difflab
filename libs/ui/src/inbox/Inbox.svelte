<script lang="ts">
  import {
    Select,
    SelectContent,
    SelectItem,
    SelectItemIndicator,
    SelectItemText,
    SelectTrigger,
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
  let listOpen = $state(true)
  let listWidth = $state(272)
  let resizingList = $state(false)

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

  function startListResize(event: PointerEvent) {
    event.preventDefault()
    const startX = event.clientX
    const startWidth = listWidth
    resizingList = true

    function onMove(moveEvent: PointerEvent) {
      const delta = moveEvent.clientX - startX
      listWidth = Math.max(200, Math.min(440, startWidth + delta))
    }

    function onUp() {
      resizingList = false
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }
</script>

<div class={inboxContainerClass} data-slot="inbox">
  <aside
    class="{inboxListPaneClass} {listOpen ? 'border-r border-border' : ''} {!resizingList
      ? 'transition-[width] duration-150 ease-linear'
      : ''}"
    style="width: {listOpen ? `${listWidth}px` : '0px'}"
    aria-label={heading}
    aria-hidden={!listOpen}
    inert={!listOpen ? true : undefined}
  >
    {#if listOpen}
      <div class={inboxToolbarClass} data-testid="inbox-list-toolbar">
        <div class="flex items-center gap-0.5" role="group" aria-label="Filter items">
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
          class="w-auto min-w-0"
        >
          <SelectTrigger
            aria-label="Sort items"
            title={`Sort: ${sortItems.find((item) => item.value === sortMode)?.label ?? 'Newest'}`}
            class="inline-flex size-6 items-center justify-center rounded-sm border-0 bg-transparent p-0 text-muted-foreground shadow-none hover:bg-accent hover:text-accent-foreground"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.75"
              stroke-linecap="round"
              stroke-linejoin="round"
              class="size-3.5"
              aria-hidden="true"
            >
              <path d="m3 16 4 4 4-4" />
              <path d="M7 20V4" />
              <path d="m21 8-4-4-4 4" />
              <path d="M17 4v16" />
            </svg>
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
        <p class="px-3 py-4 text-xs text-muted-foreground">{emptyMessage}</p>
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

      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize list pane"
        class="absolute top-0 right-0 z-10 h-full w-1 cursor-col-resize hover:bg-ring/40"
        onpointerdown={startListResize}
      ></div>
    {/if}
  </aside>

  <div class={inboxDetailColumnClass}>
    <div
      class="flex h-8 shrink-0 items-stretch justify-between border-b border-border bg-sidebar select-none"
      data-testid="inbox-content-toolbar"
    >
      <div
        class="flex min-w-0 flex-1 items-stretch overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        <button
          type="button"
          data-testid="toggle-inbox-list"
          aria-label={listOpen ? 'Collapse list pane' : 'Expand list pane'}
          title={listOpen ? 'Hide list' : 'Show list'}
          aria-pressed={listOpen}
          class="inline-flex h-full w-8 shrink-0 items-center justify-center border-r border-border transition-colors {listOpen
            ? 'text-foreground hover:bg-accent/60'
            : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'}"
          onclick={() => (listOpen = !listOpen)}
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.75"
            stroke-linecap="round"
            stroke-linejoin="round"
            class="size-3.5"
            aria-hidden="true"
          >
            <path d="M8 6h13" />
            <path d="M8 12h13" />
            <path d="M8 18h13" />
            <path d="M3 6h.01" />
            <path d="M3 12h.01" />
            <path d="M3 18h.01" />
          </svg>
        </button>

        {#if contentTabs}
          {@render contentTabs()}
        {/if}
      </div>

      {#if contentToolbarActions}
        <div class="flex shrink-0 items-stretch">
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
