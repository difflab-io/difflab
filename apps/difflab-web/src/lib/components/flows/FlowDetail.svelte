<script lang="ts">
  import { VStack } from '@cloudvoyant/helical-svelte'
  import {
    FileExplorerWidget,
    FileViewer,
    FileViewerSkeleton,
    FileViewerTabs,
    InboxDetail,
    LogsWidget,
    WidgetContent,
    WidgetMenu,
    type WidgetRegistration,
  } from '@difflab/ui'
  import { FolderTree, ScrollText } from 'lucide-svelte'
  import { ArtifactHeader, type ArtifactDetailViewModel } from '../artifacts/index.js'

  let {
    detail,
    emptyMessage,
    onOpenTab,
    onActivateTab,
    onCloseTab,
  }: {
    detail: ArtifactDetailViewModel
    emptyMessage: string
    onOpenTab: (path: string) => void
    onActivateTab: (path: string) => void
    onCloseTab: (path: string) => void
  } = $props()
</script>

{#snippet logsIcon()}
  <ScrollText class="size-3.5 shrink-0" aria-hidden="true" />
{/snippet}

{#snippet explorerIcon()}
  <FolderTree class="size-3.5 shrink-0" aria-hidden="true" />
{/snippet}

{#snippet skeleton()}
  {@const skeletonWidgets: readonly WidgetRegistration[] = [
    { id: 'logs', label: 'Logs', icon: logsIcon },
    { id: 'explorer', label: 'Files', icon: explorerIcon },
  ]}
  <InboxDetail>
    {#snippet contentToolbarActions()}
      <WidgetMenu widgets={skeletonWidgets} disabled />
    {/snippet}
    <FileViewerSkeleton>
      {#snippet header()}
        {#if detail.selected && !detail.isNavigating}
          <ArtifactHeader item={detail.selected} />
        {/if}
      {/snippet}
    </FileViewerSkeleton>
  </InboxDetail>
{/snippet}

{#if detail.isNavigating || detail.isLoading}
  {@render skeleton()}
{:else if detail.hasError}
  <InboxDetail>
    <div class="flex h-full items-center justify-center">
      <p class="text-xs text-muted-foreground">{emptyMessage}</p>
    </div>
  </InboxDetail>
{:else}
  {#snippet logsContent()}
    <LogsWidget
      entries={detail.logs.entries}
      format={detail.logs.format}
      sourcePath={detail.logs.sourcePath}
    />
  {/snippet}
  {#snippet explorerContent()}
    <FileExplorerWidget
      paths={detail.filePaths}
      activePath={detail.activeTabPath}
      rootLabel={detail.selected?.repoDisplay?.displayName ?? detail.selected?.repoSlug ?? null}
      onSelect={onOpenTab}
    />
  {/snippet}
  {@const widgets: readonly WidgetRegistration[] = [
    { id: 'logs', label: 'Logs', icon: logsIcon, content: logsContent },
    { id: 'explorer', label: 'Files', icon: explorerIcon, content: explorerContent },
  ]}
  <InboxDetail>
    {#snippet contentTabs()}
      <FileViewerTabs
        openTabs={detail.openTabs}
        activeTabPath={detail.activeTabPath}
        primaryPath={detail.primaryPath}
        onActivate={onActivateTab}
        onClose={onCloseTab}
      />
    {/snippet}

    {#snippet contentToolbarActions()}
      <WidgetMenu {widgets} />
    {/snippet}

    {#snippet rightSidebar()}
      <WidgetContent {widgets} />
    {/snippet}

    {#if detail.selected && detail.activeFile}
      <VStack class="mx-auto max-w-4xl gap-5">
        <ArtifactHeader item={detail.selected} />
        <FileViewer file={detail.activeFile} />
      </VStack>
    {:else}
      <div class="flex h-full items-center justify-center">
        <p class="text-xs text-muted-foreground">{emptyMessage}</p>
      </div>
    {/if}
  </InboxDetail>
{/if}
