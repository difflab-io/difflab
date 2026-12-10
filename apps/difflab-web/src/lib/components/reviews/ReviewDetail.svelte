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
    WidgetContent,
    WidgetMenu,
    type WidgetRegistration,
  } from '@difflab/ui'
  import { FolderTree } from 'lucide-svelte'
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

  function findPrimaryFile(list: ReadonlyArray<UiArtifactFile>): UiArtifactFile | null {
    return (
      list.find((file) => file.relativePath === 'REVIEW.md') ??
      list.find((file) => !file.relativePath.startsWith('revisions/')) ??
      list[0] ??
      null
    )
  }
</script>

{#snippet explorerIcon()}
  <FolderTree class="size-3.5 shrink-0" aria-hidden="true" />
{/snippet}

{#snippet skeleton()}
  {@const skeletonWidgets: readonly WidgetRegistration[] = [
    { id: 'explorer', label: 'Files', icon: explorerIcon },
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
    {@const primaryFile = findPrimaryFile(loadedFiles)}
    {@const primaryPath = primaryFile?.relativePath ?? null}
    {@const selectionKey = selected?.id ?? null}
    {@const openTabs = viewer.getOpenTabs(selectionKey, primaryPath)}
    {@const activeTabPath = viewer.getActiveTabPath(selectionKey, primaryPath)}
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
    {@const widgets: readonly WidgetRegistration[] = [
      { id: 'explorer', label: 'Files', icon: explorerIcon, content: explorerContent },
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
          <ArtifactHeader item={selected} />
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
