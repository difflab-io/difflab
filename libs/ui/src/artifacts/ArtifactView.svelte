<script lang="ts">
  import { Badge, HStack, Prose, VStack } from '@cloudvoyant/helical-svelte'
  import { CodeBlock } from '@cloudvoyant/helical-svelte/code-block'
  import { Mermaid } from '@cloudvoyant/helical-svelte/mermaid'
  import { Inbox, inboxFileTabVariants, type InboxGroup } from '../inbox/index.js'
  import {
    FileExplorerWidget,
    LogsWidget,
    WidgetSidebar,
    type WidgetDefinition,
  } from '../widgets/index.js'
  import { filterPillVariants } from './styles.js'
  import type { ArtifactViewProps, UiArtifactFile } from './types.js'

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

  const sectionKind = $derived.by((): 'plans' | 'reviews' | 'flows' => {
    const normalized = heading.toLowerCase()
    if (normalized === 'reviews') return 'reviews'
    if (normalized === 'flows') return 'flows'
    return 'plans'
  })

  const revisionCount = $derived(
    files.filter((file) => file.relativePath.startsWith('revisions/')).length,
  )

  const logFile = $derived(
    files.find(
      (file) =>
        /(^|\/)logs?\.txt$/i.test(file.relativePath) ||
        /(^|\/)logs?\.jsonl?$/i.test(file.relativePath),
    ) ?? null,
  )

  const logEntryCount = $derived.by(() => {
    if (!logFile?.rawText) return 0
    return logFile.rawText
      .replace(/\r\n/g, '\n')
      .split('\n')
      .filter((line) => line.trim().length > 0).length
  })

  const primaryFile = $derived.by((): UiArtifactFile | null => {
    const preferredName =
      sectionKind === 'plans' ? 'PLAN.md' : sectionKind === 'reviews' ? 'REVIEW.md' : 'FLOW.md'
    return (
      files.find((file) => file.relativePath === preferredName) ??
      files.find(
        (file) =>
          !file.relativePath.startsWith('revisions/') &&
          file.relativePath !== logFile?.relativePath,
      ) ??
      files[0] ??
      null
    )
  })

  let openTabs = $state<string[]>([])
  let activeTabPath = $state<string | null>(null)
  let widgetSidebarOpen = $state(false)
  let activeWidgetId = $state<string>('explorer')

  $effect(() => {
    void selectedId
    const initial = primaryFile?.relativePath ?? null
    openTabs = initial ? [initial] : []
    activeTabPath = initial
  })

  const widgets = $derived.by((): WidgetDefinition[] => {
    if (sectionKind === 'plans') {
      return [
        { id: 'explorer', label: 'Files', icon: 'explorer', badge: files.length },
        { id: 'logs', label: 'Logs', icon: 'logs', badge: logEntryCount },
      ]
    }
    if (sectionKind === 'reviews') {
      return [{ id: 'explorer', label: 'Files', icon: 'explorer', badge: files.length }]
    }
    return [
      { id: 'logs', label: 'Logs', icon: 'logs', badge: logEntryCount },
      { id: 'explorer', label: 'Files', icon: 'explorer', badge: files.length },
    ]
  })

  const resolvedWidgetId = $derived(
    widgets.some((w) => w.id === activeWidgetId) ? activeWidgetId : (widgets[0]?.id ?? 'explorer'),
  )

  const activeFile = $derived(
    files.find((file) => file.relativePath === activeTabPath) ?? primaryFile,
  )

  const explorerPaths = $derived(files.map((file) => file.relativePath))

  const groups = $derived.by((): InboxGroup[] => {
    const active = items
      .filter((item) => (item.status ?? '').toLowerCase() !== 'completed')
      .map((item) => ({
        id: item.id,
        title: item.title,
        subtitle: item.repoSlug,
        status: item.status ?? 'draft',
        href: item.href,
        sortKey: item.id,
      }))
    const completed = items
      .filter((item) => (item.status ?? '').toLowerCase() === 'completed')
      .map((item) => ({
        id: item.id,
        title: item.title,
        subtitle: item.repoSlug,
        status: 'completed',
        href: item.href,
        sortKey: item.id,
      }))
    return [
      { id: 'active', label: 'Active', items: active },
      { id: 'completed', label: 'Completed', items: completed },
    ]
  })

  function openFileTab(relativePath: string) {
    if (!openTabs.includes(relativePath)) {
      openTabs = [...openTabs, relativePath]
    }
    activeTabPath = relativePath
  }

  function closeFileTab(relativePath: string) {
    if (relativePath === primaryFile?.relativePath) return
    const nextTabs = openTabs.filter((tab) => tab !== relativePath)
    openTabs = nextTabs
    if (activeTabPath === relativePath) {
      activeTabPath = nextTabs[nextTabs.length - 1] ?? primaryFile?.relativePath ?? null
    }
  }

  function tabLabel(relativePath: string): string {
    const parts = relativePath.split('/')
    return parts[parts.length - 1] ?? relativePath
  }

  function inferLanguage(relativePath: string): string {
    const ext = relativePath.split('.').pop()?.toLowerCase()
    if (ext === 'yaml' || ext === 'yml') return 'yaml'
    if (ext === 'json' || ext === 'jsonl') return 'json'
    if (ext === 'ts') return 'ts'
    if (ext === 'js') return 'js'
    if (ext === 'sh') return 'bash'
    if (ext === 'md') return 'markdown'
    return 'text'
  }
</script>

<Inbox {heading} {groups} {selectedId} {emptyMessage}>
  {#snippet listToolbarActions()}
    {#if mode === 'cloud'}
      <HStack class="ml-1 gap-1 border-l border-border pl-2" data-testid="author-filter">
        <a href={mineHref} class={filterPillVariants({ active: authorFilter === 'mine' })}>
          Mine
        </a>
        <a href={allHref} class={filterPillVariants({ active: authorFilter === 'all' })}> All </a>
      </HStack>
    {/if}
  {/snippet}

  {#snippet contentTabs()}
    {#each openTabs as tabPath (tabPath)}
      {@const isActive = tabPath === activeTabPath}
      {@const isPrimary = tabPath === primaryFile?.relativePath}
      <div
        class="inline-flex h-full shrink-0 items-stretch border-r border-border {isActive
          ? 'bg-background'
          : ''}"
      >
        <button
          type="button"
          class={inboxFileTabVariants({ active: isActive })}
          title={tabPath}
          aria-current={isActive ? 'page' : undefined}
          onclick={() => (activeTabPath = tabPath)}
        >
          <span>{tabLabel(tabPath)}</span>
        </button>
        {#if !isPrimary}
          <button
            type="button"
            class="mr-1 inline-flex size-4 self-center items-center justify-center rounded-none text-muted-foreground hover:bg-accent hover:text-foreground"
            aria-label={`Close ${tabPath}`}
            onclick={() => closeFileTab(tabPath)}
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              class="size-2.5"
              aria-hidden="true"
            >
              <path d="M18 6 6 18" />
              <path d="m6 6 12 12" />
            </svg>
          </button>
        {/if}
      </div>
    {/each}
  {/snippet}

  {#snippet contentToolbarActions()}
    <button
      type="button"
      data-testid="toggle-widget-sidebar"
      aria-label="Toggle widget sidebar"
      title={widgetSidebarOpen ? 'Hide widgets' : 'Show widgets'}
      aria-pressed={widgetSidebarOpen}
      class="inline-flex h-full w-8 items-center justify-center border-l border-border transition-colors {widgetSidebarOpen
        ? 'bg-accent/70 text-accent-foreground'
        : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'}"
      onclick={() => (widgetSidebarOpen = !widgetSidebarOpen)}
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.65"
        stroke-linecap="round"
        stroke-linejoin="round"
        class="size-3.5"
        aria-hidden="true"
      >
        <rect width="7" height="7" x="14" y="3" rx="1" />
        <path
          d="M10 21V8a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-5a1 1 0 0 0-1-1H3"
        />
      </svg>
    </button>
  {/snippet}

  {#snippet rightSidebar()}
    <WidgetSidebar
      open={widgetSidebarOpen}
      {widgets}
      activeWidgetId={resolvedWidgetId}
      onSelectWidget={(id) => (activeWidgetId = id)}
      onClose={() => (widgetSidebarOpen = false)}
    >
      {#snippet children(widgetId)}
        {#if widgetId === 'logs'}
          <LogsWidget
            content={logFile?.rawText ?? null}
            sourcePath={logFile?.relativePath ?? null}
          />
        {:else}
          <FileExplorerWidget
            paths={explorerPaths}
            activePath={activeTabPath}
            rootLabel={selectedRepoSlug}
            onSelect={openFileTab}
          />
        {/if}
      {/snippet}
    </WidgetSidebar>
  {/snippet}

  {#if selectedTitle && activeFile}
    <VStack class="mx-auto max-w-4xl gap-5">
      <header class="flex flex-col gap-1 border-b border-border/60 pb-4">
        <HStack class="flex-wrap items-center gap-2.5">
          <h2 class="text-lg font-semibold tracking-tight text-foreground">{selectedTitle}</h2>
          {#if selectedStatus}
            <Badge variant="outline">{selectedStatus}</Badge>
          {/if}
        </HStack>
        <p class="font-mono text-[11px] text-muted-foreground">
          {#if selectedRepoSlug}
            {selectedRepoSlug}
          {/if}
          {#if sectionKind === 'plans' && revisionCount > 0}
            {selectedRepoSlug ? ' · ' : ''}revision {revisionCount}
          {/if}
        </p>
      </header>

      {#if activeFile.blocks && activeFile.blocks.length > 0}
        <div class="flex flex-col gap-4">
          {#each activeFile.blocks as block, idx (`${activeFile.relativePath}:${idx}`)}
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
      {:else if activeFile.html}
        <Prose size="sm" class="max-w-none">
          {@html activeFile.html}
        </Prose>
      {:else}
        <CodeBlock
          code={activeFile.rawText}
          filename={activeFile.relativePath}
          language={inferLanguage(activeFile.relativePath)}
        />
      {/if}
    </VStack>
  {:else}
    <div class="flex h-full items-center justify-center">
      <p class="text-xs text-muted-foreground">{emptyMessage}</p>
    </div>
  {/if}
</Inbox>
