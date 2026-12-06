<script lang="ts">
  import { Badge, Card, CardBody, HStack, VStack } from '@cloudvoyant/helical-svelte'
  import { Inbox, inboxFileTabVariants, type InboxGroup } from '../inbox/index.js'
  import { filterPillVariants, markdownBodyClass } from './styles.js'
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

  let activeFile = $state<string | null>(null)

  const groups = $derived.by((): InboxGroup[] => {
    const active = items
      .filter((item) => (item.status ?? '').toLowerCase() !== 'completed')
      .map((item) => ({
        id: item.id,
        title: item.title,
        subtitle: item.repoSlug,
        status: item.status ?? 'draft',
        href: item.href,
      }))
    const completed = items
      .filter((item) => (item.status ?? '').toLowerCase() === 'completed')
      .map((item) => ({
        id: item.id,
        title: item.title,
        subtitle: item.repoSlug,
        status: 'completed',
        href: item.href,
      }))
    return [
      { id: 'active', label: 'Active', items: active },
      { id: 'completed', label: 'Completed', items: completed },
    ]
  })

  const visibleFiles = $derived(
    activeFile ? files.filter((f) => f.relativePath === activeFile) : files,
  )

  const searchPlaceholder = $derived(`Find ${heading.toLowerCase().replace(/s$/, '')}...`)
</script>

<Inbox {heading} {searchPlaceholder} {groups} {selectedId} {emptyMessage}>
  {#snippet headerActions()}
    {#if mode === 'cloud'}
      <HStack class="gap-1" data-testid="author-filter">
        <a href={mineHref} class={filterPillVariants({ active: authorFilter === 'mine' })}>
          Mine
        </a>
        <a href={allHref} class={filterPillVariants({ active: authorFilter === 'all' })}> All </a>
      </HStack>
    {/if}
  {/snippet}

  {#if selectedTitle && files.length > 0}
    <VStack class="gap-5">
      <header class="flex flex-col gap-1">
        <HStack class="flex-wrap items-center gap-2.5">
          <h2 class="text-xl font-semibold tracking-tight text-foreground">{selectedTitle}</h2>
          {#if selectedStatus}
            <Badge variant="outline">{selectedStatus}</Badge>
          {/if}
        </HStack>
        <p class="text-xs text-muted-foreground">
          {#if selectedRepoSlug}
            {selectedRepoSlug} ·
          {/if}
          {files.length}
          {files.length === 1 ? 'file' : 'files'}
        </p>
      </header>

      {#if files.length > 1}
        <nav class="flex items-center gap-1 border-b border-border" aria-label="Artifact files">
          <button
            type="button"
            class={inboxFileTabVariants({ active: activeFile === null })}
            onclick={() => (activeFile = null)}
          >
            All ({files.length})
          </button>
          {#each files as file (file.relativePath)}
            <button
              type="button"
              class={inboxFileTabVariants({ active: activeFile === file.relativePath })}
              onclick={() => (activeFile = file.relativePath)}
            >
              {file.relativePath}
            </button>
          {/each}
        </nav>
      {/if}

      {#each visibleFiles as file (file.relativePath)}
        <Card class="bg-background">
          <CardBody class="p-6">
            <div class="mb-3 font-mono text-xs font-medium text-muted-foreground">
              {file.relativePath}
            </div>
            {#if file.html}
              <div class={markdownBodyClass}>
                {@html file.html}
              </div>
            {:else}
              <pre
                class="overflow-x-auto rounded-md bg-muted/60 p-4 font-mono text-xs text-foreground">{file.rawText}</pre>
            {/if}
          </CardBody>
        </Card>
      {/each}
    </VStack>
  {:else}
    <Card class="max-w-lg bg-background">
      <CardBody class="p-6">
        <p class="text-sm text-muted-foreground">{emptyMessage}</p>
      </CardBody>
    </Card>
  {/if}
</Inbox>
