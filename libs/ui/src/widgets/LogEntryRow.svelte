<script lang="ts">
  import { Badge, HStack, VStack } from '@cloudvoyant/helical-svelte'
  import type { LogEntryLevel, ParsedLogWidgetEntry } from './types.js'

  let { entry }: { entry: ParsedLogWidgetEntry } = $props()

  function levelColor(level: LogEntryLevel): 'info' | 'warn' | 'danger' {
    if (level === 'error') return 'danger'
    return level
  }
</script>

{#if entry.kind === 'jsonl'}
  <li
    class="px-3 py-2 text-sidebar-foreground hover:bg-muted/40"
    data-log-format="jsonl"
    data-log-level={entry.level ?? 'info'}
  >
    <VStack class="gap-1">
      <HStack class="flex-wrap items-center gap-1.5">
        <time
          datetime={entry.ts}
          title={entry.ts}
          class="shrink-0 text-[10px] text-muted-foreground tabular-nums"
        >
          {entry.displayTime}
        </time>
        {#if entry.level}
          <Badge
            variant="subtle"
            color={levelColor(entry.level)}
            size="xs"
            class="font-mono uppercase"
          >
            {entry.level}
          </Badge>
        {/if}
        {#if entry.phase}
          <Badge
            variant="outline"
            color="secondary"
            size="xs"
            class="font-mono"
            data-log-phase={entry.phase}
          >
            {entry.phase}
          </Badge>
        {/if}
        {#if entry.event}
          <Badge
            variant="outline"
            color="secondary"
            size="xs"
            class="font-mono"
            data-log-event={entry.event}
          >
            {entry.event}
          </Badge>
        {/if}
      </HStack>
      <p class="break-words text-[11px] text-sidebar-foreground">{entry.msg}</p>
    </VStack>
  </li>
{:else}
  <li
    class="px-3 py-1.5 break-words text-sidebar-foreground hover:bg-muted/40"
    data-log-format="plain"
  >
    {entry.raw}
  </li>
{/if}
