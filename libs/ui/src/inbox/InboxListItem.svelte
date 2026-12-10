<script lang="ts">
  import { inboxStyles } from './styles.js'
  import type { InboxListItemProps } from './types.js'

  let { item, selected, onSelect }: InboxListItemProps = $props()
</script>

<a
  href={item.href}
  class={inboxStyles.row({ selected })}
  aria-current={selected ? 'page' : undefined}
  onclick={() => onSelect?.(item)}
>
  <div class="truncate">{item.title}</div>
  {#if item.subtitle || item.status}
    <div
      class="mt-1 flex items-center justify-between gap-2 text-[11px] font-normal text-muted-foreground"
    >
      <span class="truncate">{item.subtitle ?? ''}</span>
      {#if item.status}
        <span class="shrink-0 font-mono text-[10px] uppercase opacity-75">
          {item.status}
        </span>
      {/if}
    </div>
  {/if}
</a>
