<script lang="ts">
  import { navigating } from '$app/state'
  import { VStack } from '@cloudvoyant/helical-svelte'
  import { InboxDetail, WidgetContent, WidgetMenu, type WidgetMenuItem } from '@difflab/ui'
  import { FolderTree, ScrollText } from 'lucide-svelte'
  import { ArtifactHeader, type UiArtifactFile, type UiArtifactItem } from '../artifacts/index.js'
  import {
    FileViewer,
    FileViewerService,
    FileViewerSkeleton,
    FileViewerTabs,
  } from '../file-viewer/index.js'
  import { FileExplorerWidget, LogsWidget } from '../widgets/index.js'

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

  const baseWidgets: readonly WidgetMenuItem[] = [
    { id: 'explorer', label: 'Files' },
    { id: 'logs', label: 'Logs' },
  ]

  function findLogFile(list: ReadonlyArray<UiArtifactFile>): UiArtifactFile | null {
    return (
      list.find(
        (file) =>
          /(^|\/)logs?\.txt$/i.test(file.relativePath) ||
          /(^|\/)logs?\.jsonl?$/i.test(file.relativePath),
      ) ?? null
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
          file.relativePath !== logFile?.relativePath,
      ) ??
      list[0] ??
      null
    )
  }
</script>

{#snippet widgetIcon(widget: WidgetMenuItem)}
  {#if widget.id === 'logs'}
    <ScrollText class="size-3.5 shrink-0" aria-hidden="true" />
  {:else}
    <FolderTree class="size-3.5 shrink-0" aria-hidden="true" />
  {/if}
{/snippet}

{#snippet skeleton()}
  <InboxDetail>
    {#snippet contentToolbarActions()}
      <WidgetMenu widgets={baseWidgets} disabled icon={widgetIcon} />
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
        <WidgetMenu widgets={baseWidgets} icon={widgetIcon} />
      {/snippet}

      {#snippet rightSidebar()}
        <WidgetContent widgets={baseWidgets}>
          {#snippet children(widgetId)}
            {#if widgetId === 'logs'}
              <LogsWidget
                content={logFile?.rawText ?? null}
                sourcePath={logFile?.relativePath ?? null}
              />
            {:else}
              <FileExplorerWidget
                paths={loadedFiles.map((file) => file.relativePath)}
                activePath={activeTabPath}
                rootLabel={selected?.repoDisplay?.displayName ?? selected?.repoSlug ?? null}
                onSelect={(path) => viewer.openTab(selectionKey, primaryPath, path)}
              />
            {/if}
          {/snippet}
        </WidgetContent>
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
