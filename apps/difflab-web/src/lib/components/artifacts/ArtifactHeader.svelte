<script lang="ts">
  import { Badge, HStack } from '@cloudvoyant/helical-svelte'
  import { ForgeIcon } from '@difflab/ui'
  import type { UiArtifactItem } from './types.js'

  let {
    item,
    extraBadge = null,
  }: {
    item: UiArtifactItem
    extraBadge?: string | null
  } = $props()

  const displayRepo = $derived(item.repoDisplay)
</script>

<header class="flex flex-col gap-1 border-b border-border/60 pb-4">
  <HStack class="flex-wrap items-center gap-2.5">
    <h2 class="text-lg font-semibold tracking-tight text-foreground">{item.title}</h2>
    {#if item.status}
      <Badge variant="outline">{item.status}</Badge>
    {/if}
    {#if extraBadge}
      <Badge variant="outline">{extraBadge}</Badge>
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
