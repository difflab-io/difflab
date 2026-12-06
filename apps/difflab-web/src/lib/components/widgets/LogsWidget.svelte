<script lang="ts">
  import type { LogsWidgetProps } from './types.js'

  let {
    content,
    sourcePath = null,
    emptyMessage = 'No logs recorded yet.',
  }: LogsWidgetProps = $props()

  const lines = $derived.by(() => {
    if (!content) return []
    return content
      .replace(/\r\n/g, '\n')
      .split('\n')
      .filter((line, idx, arr) => !(idx === arr.length - 1 && line === ''))
  })
</script>

<div class="flex min-h-0 flex-1 flex-col" data-testid="logs-widget">
  {#if sourcePath && lines.length > 0}
    <div
      class="border-b border-border/60 px-3 py-1.5 font-mono text-[10px] text-muted-foreground truncate"
      title={sourcePath}
    >
      {sourcePath} · {lines.length}
      {lines.length === 1 ? 'entry' : 'entries'}
    </div>
  {/if}

  {#if lines.length === 0}
    <p class="px-3 py-3 text-xs text-muted-foreground">{emptyMessage}</p>
  {:else}
    <ol class="flex flex-col divide-y divide-border/40 font-mono text-[11px] leading-relaxed">
      {#each lines as line, idx (idx)}
        <li class="px-3 py-1.5 break-words text-sidebar-foreground hover:bg-muted/40">
          {line}
        </li>
      {/each}
    </ol>
  {/if}
</div>
