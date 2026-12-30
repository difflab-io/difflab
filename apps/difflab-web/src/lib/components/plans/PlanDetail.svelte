<script lang="ts">
  import { navigating } from '$app/state'
  import { VStack } from '@cloudvoyant/helical-svelte'
  import {
    FileExplorerWidget,
    FileViewer,
    FileViewerService,
    FileViewerSkeleton,
    FileViewerTabs,
    InboxDetail,
    LogsWidget,
    WidgetContent,
    WidgetMenu,
    type WidgetRegistration,
  } from '@difflab/ui'
  import { FolderTree, ScrollText } from 'lucide-svelte'
  import { ArtifactHeader, type UiArtifactFile, type UiArtifactItem } from '../artifacts/index.js'

  let {
    selected,
    files,
    emptyMessage,
  }: {
    selected: UiArtifactItem | null
    files: ReadonlyArray<UiArtifactFile> | Promise<ReadonlyArray<UiArtifactFile>>
    emptyMessage: string
  } = $props()

  const viewer = new FileViewerService()
  const isNavigating = $derived(Boolean(navigating.to))

  function isProgressLogPath(path: string): boolean {
    return /(^|\/)logs?\.jsonl?$/i.test(path) || /(^|\/)logs?\.txt$/i.test(path)
  }

  function findLogFile(list: ReadonlyArray<UiArtifactFile>): UiArtifactFile | null {
    return (
      list.find((file) => /(^|\/)logs\.jsonl$/i.test(file.relativePath)) ??
      list.find((file) => /(^|\/)log\.jsonl?$/i.test(file.relativePath)) ??
      list.find((file) => /(^|\/)logs\.txt$/i.test(file.relativePath)) ??
      list.find((file) => /(^|\/)log\.txt$/i.test(file.relativePath)) ??
      null
    )
  }

  function findPrimaryFile(
    list: ReadonlyArray<UiArtifactFile>,
    logFile: UiArtifactFile | null,
  ): UiArtifactFile | null {
    return (
      list.find((file) => file.relativePath === 'PLAN.md') ??
      list.find(
        (file) =>
          !file.relativePath.startsWith('revisions/') &&
          file.relativePath !== logFile?.relativePath &&
          !isProgressLogPath(file.relativePath),
      ) ??
      list[0] ??
      null
    )
  }
</script>

{#snippet explorerIcon()}
  <FolderTree class="size-3.5 shrink-0" aria-hidden="true" />
{/snippet}

{#snippet logsIcon()}
  <ScrollText class="size-3.5 shrink-0" aria-hidden="true" />
{/snippet}

{#snippet skeleton()}
  {@const skeletonWidgets: readonly WidgetRegistration[] = [
    { id: 'explorer', label: 'Files', icon: explorerIcon },
    { id: 'logs', label: 'Logs', icon: logsIcon },
  ]}
  <InboxDetail>
    {#snippet contentToolbarActions()}
      <WidgetMenu widgets={skeletonWidgets} disabled />
    {/snippet}
    <FileViewerSkeleton>
      {#snippet header()}
        {#if selected && !isNavigating}
          <ArtifactHeader item={selected} />
        {/if}
      {/snippet}
    </FileViewerSkeleton>
  </InboxDetail>
{/snippet}

{#if isNavigating}
  {@render skeleton()}
{:else}
  {#await files}
    {@render skeleton()}
  {:then loadedFiles}
    {@const logFile = findLogFile(loadedFiles)}
    {@const primaryFile = findPrimaryFile(loadedFiles, logFile)}
    {@const primaryPath = primaryFile?.relativePath ?? null}
    {@const selectionKey = selected?.id ?? null}
    {@const openTabs = viewer.getOpenTabs(selectionKey, primaryPath)}
    {@const activeTabPath = viewer.getActiveTabPath(selectionKey, primaryPath)}
    {@const revisionCount = loadedFiles.filter((f) =>
      f.relativePath.startsWith('revisions/'),
    ).length}
    {@const activeFile =
      loadedFiles.find((file) => file.relativePath === activeTabPath) ?? primaryFile}
    {#snippet explorerContent()}
      <FileExplorerWidget
        paths={loadedFiles.map((file) => file.relativePath)}
        activePath={activeTabPath}
        rootLabel={selected?.repoDisplay?.displayName ?? selected?.repoSlug ?? null}
        onSelect={(path) => viewer.openTab(selectionKey, primaryPath, path)}
      />
    {/snippet}
    {#snippet logsContent()}
      <LogsWidget content={logFile?.rawText ?? null} sourcePath={logFile?.relativePath ?? null} />
    {/snippet}
    {@const widgets: readonly WidgetRegistration[] = [
      { id: 'explorer', label: 'Files', icon: explorerIcon, content: explorerContent },
      { id: 'logs', label: 'Logs', icon: logsIcon, content: logsContent },
    ]}
    <InboxDetail>
      {#snippet contentTabs()}
        <FileViewerTabs
          {openTabs}
          {activeTabPath}
          {primaryPath}
          onActivate={(path) => viewer.activateTab(selectionKey, primaryPath, path)}
          onClose={(path) => viewer.closeTab(selectionKey, primaryPath, path)}
        />
      {/snippet}

      {#snippet contentToolbarActions()}
        <WidgetMenu {widgets} />
      {/snippet}

      {#snippet rightSidebar()}
        <WidgetContent {widgets} />
      {/snippet}

      {#if selected && activeFile}
        <VStack class="mx-auto max-w-4xl gap-5">
          <ArtifactHeader
            item={selected}
            extraBadge={revisionCount > 0 ? `Rev ${revisionCount}` : null}
          />
          <FileViewer file={activeFile} />
        </VStack>
      {:else}
        <div class="flex h-full items-center justify-center">
          <p class="text-xs text-muted-foreground">{emptyMessage}</p>
        </div>
      {/if}
    </InboxDetail>
  {:catch}
    <InboxDetail>
      <div class="flex h-full items-center justify-center">
        <p class="text-xs text-muted-foreground">{emptyMessage}</p>
      </div>
    </InboxDetail>
  {/await}
{/if}
