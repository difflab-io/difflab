<script lang="ts">
  import { Badge, HStack, Prose, VStack } from '@cloudvoyant/helical-svelte'
  import { CodeBlock } from '@cloudvoyant/helical-svelte/code-block'
  import { Mermaid } from '@cloudvoyant/helical-svelte/mermaid'
  import { ForgeIcon, Inbox, inboxStyles, parseRepoRemote, type InboxGroup } from '@difflab/ui'
  import { Blocks, X } from 'lucide-svelte'
  import {
    FileExplorerWidget,
    LogsWidget,
    WidgetSidebar,
    type WidgetDefinition,
  } from '../widgets/index.js'
  import { artifactSortKey, formatArtifactDate } from './date.js'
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

  let asyncFiles = $state<ReadonlyArray<UiArtifactFile> | null>(null)
  let asyncLoading = $state(false)
  let pendingItem = $state<{ title: string; status: string | null; repoSlug: string } | null>(null)

  const resolvedFiles = $derived<ReadonlyArray<UiArtifactFile>>(
    Array.isArray(files) ? files : (asyncFiles ?? []),
  )
  const loadingDetail = $derived(asyncLoading || (!Array.isArray(files) && asyncFiles === null))

  $effect(() => {
    const source = files
    if (Array.isArray(source)) {
      asyncFiles = null
      asyncLoading = false
      pendingItem = null
      return
    }
    let cancelled = false
    asyncLoading = true
    Promise.resolve(source)
      .then((loaded) => {
        if (cancelled) return
        asyncFiles = loaded
        asyncLoading = false
        pendingItem = null
      })
      .catch(() => {
        if (cancelled) return
        asyncFiles = []
        asyncLoading = false
        pendingItem = null
      })
    return () => {
      cancelled = true
    }
  })

  const displayTitle = $derived(pendingItem?.title ?? selectedTitle)
  const displayStatus = $derived(pendingItem ? pendingItem.status : selectedStatus)
  const displayRepoSlug = $derived(pendingItem?.repoSlug ?? selectedRepoSlug)

  const sectionKind = $derived.by((): 'plans' | 'reviews' | 'flows' => {
    const normalized = heading.toLowerCase()
    if (normalized === 'reviews') return 'reviews'
    if (normalized === 'flows') return 'flows'
    return 'plans'
  })

  const revisionCount = $derived(
    resolvedFiles.filter((file) => file.relativePath.startsWith('revisions/')).length,
  )

  const logFile = $derived(
    resolvedFiles.find(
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
      resolvedFiles.find((file) => file.relativePath === preferredName) ??
      resolvedFiles.find(
        (file) =>
          !file.relativePath.startsWith('revisions/') &&
          file.relativePath !== logFile?.relativePath,
      ) ??
      resolvedFiles[0] ??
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
        { id: 'explorer', label: 'Files', icon: 'explorer', badge: resolvedFiles.length },
        { id: 'logs', label: 'Logs', icon: 'logs', badge: logEntryCount },
      ]
    }
    if (sectionKind === 'reviews') {
      return [{ id: 'explorer', label: 'Files', icon: 'explorer', badge: resolvedFiles.length }]
    }
    return [
      { id: 'logs', label: 'Logs', icon: 'logs', badge: logEntryCount },
      { id: 'explorer', label: 'Files', icon: 'explorer', badge: resolvedFiles.length },
    ]
  })

  const resolvedWidgetId = $derived(
    widgets.some((w) => w.id === activeWidgetId) ? activeWidgetId : (widgets[0]?.id ?? 'explorer'),
  )

  const activeFile = $derived(
    resolvedFiles.find((file) => file.relativePath === activeTabPath) ?? primaryFile,
  )

  const explorerPaths = $derived(resolvedFiles.map((file) => file.relativePath))

  function formatRepoDisplay(raw: string | null | undefined): {
    workspacePrefix: string | null
    forge: ReturnType<typeof parseRepoRemote>['forge']
    displayName: string
  } | null {
    if (!raw?.trim()) return null
    const slashIdx = raw.indexOf(' / ')
    const workspacePrefix = slashIdx >= 0 ? raw.slice(0, slashIdx).trim() : null
    const slugPart = slashIdx >= 0 ? raw.slice(slashIdx + 3).trim() : raw.trim()
    const parsed = parseRepoRemote(null, slugPart)
    return {
      workspacePrefix,
      forge: parsed.forge,
      displayName: parsed.displayName,
    }
  }

  const displayRepo = $derived(formatRepoDisplay(displayRepoSlug))

  function toInboxItem(item: (typeof items)[number], status: string) {
    const dateLabel = formatArtifactDate(item.slug, item.updatedAt)
    const repo = formatRepoDisplay(item.repoSlug)
    const repoLabel = repo
      ? repo.workspacePrefix
        ? `${repo.workspacePrefix} · ${repo.displayName}`
        : repo.displayName
      : item.repoSlug
    return {
      id: item.id,
      title: item.title,
      subtitle: dateLabel ? `${dateLabel} · ${repoLabel}` : repoLabel,
      status,
      href: item.href,
      sortKey: artifactSortKey(item.slug, item.updatedAt),
    }
  }

  const groups = $derived.by((): InboxGroup[] => {
    const active = items
      .filter((item) => (item.status ?? '').toLowerCase() !== 'completed')
      .map((item) => toInboxItem(item, item.status ?? 'draft'))
    const completed = items
      .filter((item) => (item.status ?? '').toLowerCase() === 'completed')
      .map((item) => toInboxItem(item, 'completed'))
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

<Inbox
  {heading}
  {groups}
  {selectedId}
  {emptyMessage}
  onSelect={(inboxItem) => {
    const matched = items.find((entry) => entry.id === inboxItem.id)
    pendingItem = {
      title: matched?.title ?? inboxItem.title,
      status: matched?.status ?? inboxItem.status ?? null,
      repoSlug: matched?.repoSlug ?? '',
    }
    asyncLoading = true
  }}
>
  {#snippet listToolbarActions()}
    {#if mode === 'cloud'}
      <HStack class="ml-1 gap-0.5 border-l border-border pl-1.5" data-testid="author-filter">
        <a
          href={mineHref}
          class={inboxStyles.filterPill({ active: authorFilter === 'mine' })}
          aria-current={authorFilter === 'mine' ? 'true' : undefined}
        >
          Mine
        </a>
        <a
          href={allHref}
          class={inboxStyles.filterPill({ active: authorFilter === 'all' })}
          aria-current={authorFilter === 'all' ? 'true' : undefined}
        >
          All
        </a>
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
          class={inboxStyles.fileTab({ active: isActive })}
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
            <X class="size-2.5" aria-hidden="true" />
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
      <Blocks class="size-3.5" aria-hidden="true" />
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
            rootLabel={displayRepo?.displayName ?? displayRepoSlug}
            onSelect={openFileTab}
          />
        {/if}
      {/snippet}
    </WidgetSidebar>
  {/snippet}

  {#if loadingDetail}
    <VStack
      class="mx-auto max-w-4xl gap-5"
      data-testid="artifact-loading-skeleton"
      aria-busy="true"
    >
      <header class="flex flex-col gap-2 border-b border-border/60 pb-4">
        {#if displayTitle}
          <HStack class="flex-wrap items-center gap-2.5">
            <h2 class="text-lg font-semibold tracking-tight text-foreground">{displayTitle}</h2>
            {#if displayStatus}
              <Badge variant="outline">{displayStatus}</Badge>
            {/if}
          </HStack>
          {#if displayRepo}
            <p class="inline-flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
              <ForgeIcon forge={displayRepo.forge} size={13} />
              <span>
                {displayRepo.workspacePrefix
                  ? `${displayRepo.workspacePrefix} · ${displayRepo.displayName}`
                  : displayRepo.displayName}
              </span>
            </p>
          {/if}
        {:else}
          <div class="h-6 w-2/5 animate-pulse rounded bg-muted"></div>
          <div class="h-3.5 w-1/4 animate-pulse rounded bg-muted/70"></div>
        {/if}
      </header>
      <div class="flex flex-col gap-3">
        <div class="h-4 w-full animate-pulse rounded bg-muted/70"></div>
        <div class="h-4 w-11/12 animate-pulse rounded bg-muted/70"></div>
        <div class="h-4 w-4/5 animate-pulse rounded bg-muted/70"></div>
        <div class="mt-2 h-28 w-full animate-pulse rounded-md bg-muted/50"></div>
        <div class="h-4 w-5/6 animate-pulse rounded bg-muted/70"></div>
        <div class="h-4 w-2/3 animate-pulse rounded bg-muted/70"></div>
      </div>
    </VStack>
  {:else if displayTitle && activeFile}
    <VStack class="mx-auto max-w-4xl gap-5">
      <header class="flex flex-col gap-1 border-b border-border/60 pb-4">
        <HStack class="flex-wrap items-center gap-2.5">
          <h2 class="text-lg font-semibold tracking-tight text-foreground">{displayTitle}</h2>
          {#if displayStatus}
            <Badge variant="outline">{displayStatus}</Badge>
          {/if}
          {#if sectionKind === 'plans' && revisionCount > 0}
            <Badge variant="outline">Rev {revisionCount}</Badge>
          {/if}
        </HStack>
        {#if displayRepo}
          <p class="inline-flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
            <ForgeIcon forge={displayRepo.forge} size={13} />
            <span>
              {displayRepo.workspacePrefix
                ? `${displayRepo.workspacePrefix} · ${displayRepo.displayName}`
                : displayRepo.displayName}
            </span>
          </p>
        {/if}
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
