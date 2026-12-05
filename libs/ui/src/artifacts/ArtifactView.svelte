<script lang="ts">
  import {
    Badge,
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    HStack,
    VStack,
  } from '@cloudvoyant/helical-svelte'
  import { artifactItemVariants, filterPillVariants, markdownBodyClass } from './styles.js'
  import type { ArtifactViewProps } from './types.js'

  let {
    heading,
    mode,
    authorFilter,
    mineHref,
    allHref,
    items,
    selectedId,
    selectedTitle = null,
    selectedStatus = null,
    selectedRepoSlug = null,
    files = [],
    emptyMessage,
  }: ArtifactViewProps = $props()

  const activeItems = $derived(
    items.filter((item) => (item.status ?? '').toLowerCase() !== 'completed'),
  )
  const completedItems = $derived(
    items.filter((item) => (item.status ?? '').toLowerCase() === 'completed'),
  )
</script>

<div class="grid grid-cols-1 gap-6 lg:grid-cols-[18rem_1fr]">
  <aside class="flex flex-col gap-4 border-r border-border pr-4">
    <HStack class="items-center justify-between gap-2">
      <h1 class="text-sm font-semibold">{heading}</h1>
      {#if mode === 'cloud'}
        <HStack class="gap-1" data-testid="author-filter">
          <a href={mineHref} class={filterPillVariants({ active: authorFilter === 'mine' })}>
            Mine
          </a>
          <a href={allHref} class={filterPillVariants({ active: authorFilter === 'all' })}> All </a>
        </HStack>
      {/if}
    </HStack>

    {#if items.length === 0}
      <p class="text-xs text-muted-foreground">{emptyMessage}</p>
    {:else}
      {#if activeItems.length > 0}
        <section class="flex flex-col gap-1">
          <h2 class="px-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            Active
          </h2>
          {#each activeItems as item (item.id)}
            <a href={item.href} class={artifactItemVariants({ selected: item.id === selectedId })}>
              <div class="font-medium">{item.title}</div>
              <div class="mt-0.5 text-[11px] text-muted-foreground">
                {item.repoSlug} · {item.status ?? 'draft'}
              </div>
            </a>
          {/each}
        </section>
      {/if}

      {#if completedItems.length > 0}
        <section class="flex flex-col gap-1">
          <h2 class="px-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            Completed
          </h2>
          {#each completedItems as item (item.id)}
            <a href={item.href} class={artifactItemVariants({ selected: item.id === selectedId })}>
              <div class="font-medium">{item.title}</div>
              <div class="mt-0.5 text-[11px] text-muted-foreground">
                {item.repoSlug} · completed
              </div>
            </a>
          {/each}
        </section>
      {/if}
    {/if}
  </aside>

  <section>
    {#if selectedTitle && files.length > 0}
      <VStack class="gap-4">
        <Card>
          <CardHeader>
            <HStack class="items-center justify-between gap-2">
              <CardTitle>{selectedTitle}</CardTitle>
              <HStack class="gap-2">
                {#if selectedRepoSlug}
                  <Badge variant="outline">{selectedRepoSlug}</Badge>
                {/if}
                {#if selectedStatus}
                  <Badge variant="solid">{selectedStatus}</Badge>
                {/if}
              </HStack>
            </HStack>
          </CardHeader>
        </Card>

        {#each files as file (file.relativePath)}
          <Card>
            <CardHeader>
              <CardTitle class="text-xs font-mono text-muted-foreground">
                {file.relativePath}
              </CardTitle>
            </CardHeader>
            <CardBody>
              {#if file.html}
                <div class={markdownBodyClass}>
                  {@html file.html}
                </div>
              {:else}
                <pre
                  class="overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs">{file.rawText}</pre>
              {/if}
            </CardBody>
          </Card>
        {/each}
      </VStack>
    {:else}
      <Card>
        <CardBody>
          <p class="text-sm text-muted-foreground">{emptyMessage}</p>
        </CardBody>
      </Card>
    {/if}
  </section>
</div>
