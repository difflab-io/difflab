<script lang="ts">
  import { navigating } from '$app/state'
  import { Badge, HStack, VStack } from '@cloudvoyant/helical-svelte'
  import { ForgeIcon, InboxDetail } from '@difflab/ui'
  import { Blocks } from 'lucide-svelte'
  import ArtifactDetailContent from './ArtifactDetailContent.svelte'
  import { formatRepoDisplay } from './repo-display.js'
  import type { ArtifactDetailProps } from './types.js'

  let { heading, selected, files, emptyMessage }: ArtifactDetailProps = $props()

  const isNavigating = $derived(Boolean(navigating.to))
  const displayRepo = $derived(formatRepoDisplay(selected?.repoSlug))
</script>

{#snippet skeleton()}
  <InboxDetail>
    {#snippet contentToolbarActions()}
      <button
        type="button"
        data-testid="toggle-widget-sidebar"
        aria-label="Toggle widget sidebar"
        title="Show widgets"
        aria-pressed={false}
        disabled
        class="inline-flex h-full w-8 items-center justify-center border-l border-border text-muted-foreground opacity-60"
      >
        <Blocks class="size-3.5" aria-hidden="true" />
      </button>
    {/snippet}
    <VStack
      class="mx-auto max-w-4xl gap-5"
      data-testid="artifact-loading-skeleton"
      aria-busy="true"
    >
      <header class="flex flex-col gap-2 border-b border-border/60 pb-4">
        {#if selected && !isNavigating}
          <HStack class="flex-wrap items-center gap-2.5">
            <h2 class="text-lg font-semibold tracking-tight text-foreground">{selected.title}</h2>
            {#if selected.status}
              <Badge variant="outline">{selected.status}</Badge>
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
  </InboxDetail>
{/snippet}

{#if isNavigating}
  {@render skeleton()}
{:else}
  {#await files}
    {@render skeleton()}
  {:then loadedFiles}
    <ArtifactDetailContent {heading} {selected} files={loadedFiles} {emptyMessage} />
  {:catch}
    <InboxDetail>
      <div class="flex h-full items-center justify-center">
        <p class="text-xs text-muted-foreground">{emptyMessage}</p>
      </div>
    </InboxDetail>
  {/await}
{/if}
