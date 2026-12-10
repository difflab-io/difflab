<script lang="ts">
  import {
    HStack,
    Select,
    SelectContent,
    SelectItem,
    SelectItemIndicator,
    SelectItemText,
    SelectTrigger,
  } from '@cloudvoyant/helical-svelte'
  import { ArrowUpDown, Check } from 'lucide-svelte'
  import { inboxStyles } from './styles.js'
  import type { InboxListToolbarProps, InboxSortMode } from './types.js'

  let { filterMode, sortMode, onFilterChange, onSortChange, actions }: InboxListToolbarProps =
    $props()

  const sortItems: ReadonlyArray<{ value: InboxSortMode; label: string }> = [
    { value: 'newest', label: 'Newest' },
    { value: 'oldest', label: 'Oldest' },
    { value: 'title', label: 'Title' },
  ]

  function handleSortChange(details: { value: string[] }) {
    const next = details.value[0]
    if (next === 'newest' || next === 'oldest' || next === 'title') {
      onSortChange(next)
    }
  }
</script>

<HStack class={inboxStyles.toolbar} data-testid="inbox-list-toolbar">
  <div class="flex items-center gap-0.5" role="group" aria-label="Filter items">
    <button
      type="button"
      class={inboxStyles.filterPill({ active: filterMode === 'all' })}
      aria-pressed={filterMode === 'all'}
      onclick={() => onFilterChange('all')}
    >
      All
    </button>
    <button
      type="button"
      class={inboxStyles.filterPill({ active: filterMode === 'active' })}
      aria-pressed={filterMode === 'active'}
      onclick={() => onFilterChange('active')}
    >
      Active
    </button>
    {#if actions}
      {@render actions()}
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
      <ArrowUpDown class="size-3.5" aria-hidden="true" />
    </SelectTrigger>
    <SelectContent>
      {#each sortItems as item (item.value)}
        <SelectItem {item}>
          <SelectItemText>{item.label}</SelectItemText>
          <SelectItemIndicator>
            <Check class="size-3.5" aria-hidden="true" />
          </SelectItemIndicator>
        </SelectItem>
      {/each}
    </SelectContent>
  </Select>
</HStack>
