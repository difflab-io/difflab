<script lang="ts">
  import { Input } from '@cloudvoyant/helical-svelte'
  import {
    inboxContainerClass,
    inboxDetailPaneClass,
    inboxListPaneClass,
    inboxRowVariants,
  } from './styles.js'
  import type { InboxProps } from './types.js'

  let {
    heading,
    searchPlaceholder = 'Filter...',
    groups,
    selectedId,
    emptyMessage,
    headerActions,
    children,
  }: InboxProps = $props()

  let query = $state('')

  const filteredGroups = $derived.by(() => {
    const q = query.trim().toLowerCase()
    if (!q) return groups.filter((group) => group.items.length > 0)
    return groups
      .map((group) => ({
        ...group,
        items: group.items.filter(
          (item) =>
            item.title.toLowerCase().includes(q) ||
            (item.subtitle ?? '').toLowerCase().includes(q) ||
            (item.status ?? '').toLowerCase().includes(q),
        ),
      }))
      .filter((group) => group.items.length > 0)
  })

  const totalCount = $derived(groups.reduce((sum, group) => sum + group.items.length, 0))
</script>

<div class={inboxContainerClass} data-slot="inbox">
  <aside class={inboxListPaneClass} aria-label={heading}>
    <div class="flex items-center justify-between gap-2">
      <h1 class="text-base font-semibold tracking-tight text-foreground">{heading}</h1>
      {#if headerActions}
        <div>{@render headerActions()}</div>
      {/if}
    </div>

    {#if totalCount > 0}
      <Input
        type="search"
        value={query}
        oninput={(event) => (query = event.currentTarget.value)}
        placeholder={searchPlaceholder}
        aria-label={searchPlaceholder}
        class="h-8 text-xs"
      />
    {/if}

    {#if filteredGroups.length === 0}
      <p class="px-1 text-xs text-muted-foreground">{emptyMessage}</p>
    {:else}
      <div class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-1">
        {#each filteredGroups as group (group.id)}
          <section class="flex flex-col gap-0.5">
            <h2
              class="mb-1 px-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
            >
              {group.label}
            </h2>
            {#each group.items as item (item.id)}
              <a
                href={item.href}
                class={inboxRowVariants({ selected: item.id === selectedId })}
                aria-current={item.id === selectedId ? 'page' : undefined}
              >
                <div class="truncate">{item.title}</div>
                {#if item.subtitle}
                  <div class="mt-0.5 truncate text-[11px] font-normal text-muted-foreground">
                    {item.subtitle}
                  </div>
                {/if}
              </a>
            {/each}
          </section>
        {/each}
      </div>
    {/if}
  </aside>

  <section class={inboxDetailPaneClass}>
    {@render children()}
  </section>
</div>
