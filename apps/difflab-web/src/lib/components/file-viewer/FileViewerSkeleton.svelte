<script lang="ts">
  import { VStack } from '@cloudvoyant/helical-svelte'
  import type { Snippet } from 'svelte'

  let { header }: { header?: Snippet } = $props()
</script>

<VStack class="mx-auto max-w-4xl gap-5" data-testid="artifact-loading-skeleton" aria-busy="true">
  {#if header}
    {@render header()}
  {:else}
    <header class="flex flex-col gap-2 border-b border-border/60 pb-4">
      <div class="h-6 w-2/5 animate-pulse rounded bg-muted"></div>
      <div class="h-3.5 w-1/4 animate-pulse rounded bg-muted/70"></div>
    </header>
  {/if}
  <div class="flex flex-col gap-3">
    <div class="h-4 w-full animate-pulse rounded bg-muted/70"></div>
    <div class="h-4 w-11/12 animate-pulse rounded bg-muted/70"></div>
    <div class="h-4 w-4/5 animate-pulse rounded bg-muted/70"></div>
    <div class="mt-2 h-28 w-full animate-pulse rounded-md bg-muted/50"></div>
    <div class="h-4 w-5/6 animate-pulse rounded bg-muted/70"></div>
    <div class="h-4 w-2/3 animate-pulse rounded bg-muted/70"></div>
  </div>
</VStack>
