<script lang="ts">
  import { Badge, HStack, Scroll, VStack } from '@cloudvoyant/helical-svelte'
  import LogEntryRow from './LogEntryRow.svelte'
  import type { LogsWidgetProps } from './types.js'

  const FORMAT_LABELS = {
    jsonl: 'JSONL',
    mixed: 'Mixed',
    plain: 'Legacy text',
    empty: null,
  } as const

  let {
    entries,
    format = 'empty',
    sourcePath = null,
    emptyMessage = 'No logs recorded yet.',
  }: LogsWidgetProps = $props()

  const effectiveFormat = $derived(entries.length === 0 ? 'empty' : format)
  const formatLabel = $derived(FORMAT_LABELS[effectiveFormat])
</script>

<VStack class="min-h-0 flex-1" data-testid="logs-widget" data-log-source-format={effectiveFormat}>
  {#if (sourcePath || formatLabel) && entries.length > 0}
    <HStack
      class="items-center justify-between gap-2 border-b border-border/60 px-3 py-1.5 font-mono text-[10px] text-muted-foreground"
      title={sourcePath ?? undefined}
    >
      <span class="truncate">
        {#if sourcePath}{sourcePath} ·
        {/if}{entries.length}
        {entries.length === 1 ? 'entry' : 'entries'}
      </span>
      {#if formatLabel}
        <Badge variant="outline" color="secondary" size="xs" class="font-mono uppercase">
          {formatLabel}
        </Badge>
      {/if}
    </HStack>
  {/if}

  {#if entries.length === 0}
    <p class="px-3 py-3 text-xs text-muted-foreground">{emptyMessage}</p>
  {:else}
    <Scroll class="min-h-0 flex-1">
      <ol
        role="log"
        aria-live="polite"
        aria-label="Progress logs"
        class="flex flex-col divide-y divide-border/40 font-mono text-[11px] leading-relaxed"
      >
        {#each entries as entry, idx (idx)}
          <LogEntryRow {entry} />
        {/each}
      </ol>
    </Scroll>
  {/if}
</VStack>
