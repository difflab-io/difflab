<script lang="ts">
  import { Badge, Card, CardBody, HStack, Prose, VStack } from '@cloudvoyant/helical-svelte'
  import { CodeBlock } from '@cloudvoyant/helical-svelte/code-block'
  import { Mermaid } from '@cloudvoyant/helical-svelte/mermaid'
  import { Inbox, inboxFileTabVariants, type InboxGroup } from '../inbox/index.js'
  import { filterPillVariants } from './styles.js'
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

  let selectedFile = $state<string | null>(null)

  const revisionCount = $derived(
    files.filter((file) => file.relativePath.startsWith('revisions/')).length,
  )
  const mainFiles = $derived(files.filter((file) => !file.relativePath.startsWith('revisions/')))
  const primaryPlanFile = $derived(
    mainFiles.find((file) => file.relativePath === 'PLAN.md') ?? mainFiles[0] ?? null,
  )
  const isPlanView = $derived(heading.toLowerCase() === 'plans')

  $effect(() => {
    void selectedId
    selectedFile = null
  })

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

  const visibleFiles = $derived.by(() => {
    if (isPlanView) {
      return primaryPlanFile ? [primaryPlanFile] : []
    }
    if (selectedFile) {
      return mainFiles.filter((f) => f.relativePath === selectedFile)
    }
    return mainFiles
  })

  const searchPlaceholder = $derived(`Find ${heading.toLowerCase().replace(/s$/, '')}...`)

  function inferLanguage(relativePath: string): string {
    const ext = relativePath.split('.').pop()?.toLowerCase()
    if (ext === 'yaml' || ext === 'yml') return 'yaml'
    if (ext === 'json') return 'json'
    if (ext === 'ts') return 'ts'
    if (ext === 'js') return 'js'
    if (ext === 'sh') return 'bash'
    if (ext === 'md') return 'markdown'
    return 'text'
  }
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
            {selectedRepoSlug}
          {/if}
          {#if revisionCount > 0}
            {selectedRepoSlug ? ' · ' : ''}revision {revisionCount}
          {/if}
          {#if !isPlanView}
            {selectedRepoSlug || revisionCount > 0 ? ' · ' : ''}{mainFiles.length}
            {mainFiles.length === 1 ? 'file' : 'files'}
          {/if}
        </p>
      </header>

      {#if !isPlanView && mainFiles.length > 1}
        <nav class="flex items-center gap-1 border-b border-border" aria-label="Artifact files">
          <button
            type="button"
            class={inboxFileTabVariants({ active: selectedFile === null })}
            onclick={() => (selectedFile = null)}
          >
            All ({mainFiles.length})
          </button>
          {#each mainFiles as file (file.relativePath)}
            <button
              type="button"
              class={inboxFileTabVariants({ active: selectedFile === file.relativePath })}
              onclick={() => (selectedFile = file.relativePath)}
            >
              {file.relativePath}
            </button>
          {/each}
        </nav>
      {/if}

      {#each visibleFiles as file (file.relativePath)}
        <Card class="bg-background">
          <CardBody class="p-6">
            {#if !isPlanView}
              <div class="mb-3 font-mono text-xs font-medium text-muted-foreground">
                {file.relativePath}
              </div>
            {/if}
            {#if file.blocks && file.blocks.length > 0}
              <div class="flex flex-col gap-4">
                {#each file.blocks as block, idx (`${file.relativePath}:${idx}`)}
                  {#if block.kind === 'mermaid'}
                    <Mermaid code={block.code} class="my-1" />
                  {:else if block.kind === 'code'}
                    <CodeBlock code={block.code} language={block.language} />
                  {:else}
                    <Prose size="sm" class="max-w-none">
                      {@html block.html}
                    </Prose>
                  {/if}
                {/each}
              </div>
            {:else if file.html}
              <Prose size="sm" class="max-w-none">
                {@html file.html}
              </Prose>
            {:else}
              <CodeBlock
                code={file.rawText}
                filename={file.relativePath}
                language={inferLanguage(file.relativePath)}
              />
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
