<!-- Renders a DB-seeded catalog icon (`iconUrl`) or brand-colored Lucide glyph for a harness or bot principal. -->
<script lang="ts">
  import { Bot, Terminal } from 'lucide-svelte'
  import { resolveAgentMeta, resolveHarnessMeta } from '$lib/metrics/identity.js'

  type Props = {
    kind: 'harness' | 'agent'
    slug: string
    size?: number
  }

  let { kind, slug, size = 14 }: Props = $props()

  const meta = $derived(kind === 'agent' ? resolveAgentMeta(slug) : resolveHarnessMeta(slug))
  const bgStyle = $derived(
    meta.color
      ? `background: ${meta.color}1f; color: ${meta.color}; border-color: ${meta.color}40`
      : '',
  )
</script>

{#if meta.iconUrl}
  <img
    src={meta.iconUrl}
    alt={meta.label}
    width={size}
    height={size}
    class="inline-block shrink-0 rounded-xs object-contain"
  />
{:else}
  <span
    class="inline-flex shrink-0 items-center justify-center rounded-xs border border-border/60 bg-muted/40 text-muted-foreground"
    style={`width: ${size}px; height: ${size}px; ${bgStyle}`}
    title={meta.label}
    aria-hidden="true"
  >
    {#if kind === 'agent'}
      <Bot class="size-2.5" />
    {:else}
      <Terminal class="size-2.5" />
    {/if}
  </span>
{/if}
