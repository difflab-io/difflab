<!-- Renders a DB-seeded icon, sourced brand SVG for agents/harnesses, or brand-colored circular dot for models. -->
<script lang="ts">
  import { Bot, Terminal } from 'lucide-svelte'
  import { BrandIcon, DifflabLogo, resolveBrandSvgSpec } from '$lib/components/icons/index.js'
  import {
    resolveAgentMeta,
    resolveHarnessMeta,
    resolveModelBrandColor,
  } from '$lib/metrics/identity.js'
  import { colorForSeriesKey } from '$lib/metrics/view-models.js'

  type Props = {
    kind: 'harness' | 'agent' | 'model'
    slug: string
    size?: number
    color?: string | null
  }

  let { kind, slug, size = 14, color = null }: Props = $props()

  const meta = $derived(
    kind === 'model' ? null : kind === 'agent' ? resolveAgentMeta(slug) : resolveHarnessMeta(slug),
  )
  const modelColor = $derived(
    kind === 'model' ? (color ?? resolveModelBrandColor(slug) ?? colorForSeriesKey(slug)) : null,
  )
  const canonicalSlug = $derived((meta?.slug ?? slug).trim().toLowerCase())
  const isDifflab = $derived(canonicalSlug === 'difflab' || canonicalSlug === 'difflab-io')
  const hasBrandSvg = $derived(kind !== 'model' && resolveBrandSvgSpec(canonicalSlug) !== null)
  const fallbackBgStyle = $derived(
    meta?.color
      ? `background: ${meta.color}1f; color: ${meta.color}; border-color: ${meta.color}40`
      : '',
  )
</script>

{#if kind === 'model'}
  <span
    class="inline-block shrink-0 rounded-full ring-1 ring-black/10 dark:ring-white/15"
    style={`width: ${Math.max(8, Math.round(size * 0.6))}px; height: ${Math.max(8, Math.round(size * 0.6))}px; background: ${modelColor}`}
    title={slug}
    aria-hidden="true"
  ></span>
{:else if meta?.iconUrl}
  <img
    src={meta.iconUrl}
    alt={meta.label}
    width={size}
    height={size}
    class="inline-block shrink-0 rounded-xs object-contain"
  />
{:else if isDifflab}
  <span
    class="inline-flex shrink-0 items-center justify-center"
    style={`width: ${size}px; height: ${size}px;`}
    title={meta?.label ?? 'Difflab'}
    aria-hidden="true"
  >
    <DifflabLogo class="size-full" />
  </span>
{:else if hasBrandSvg}
  <BrandIcon
    slug={canonicalSlug}
    {size}
    color={color ?? meta?.color ?? null}
    title={meta?.label ?? slug}
  />
{:else}
  <span
    class="inline-flex shrink-0 items-center justify-center rounded-xs border border-border/60 bg-muted/40 text-muted-foreground"
    style={`width: ${size}px; height: ${size}px; ${fallbackBgStyle}`}
    title={meta?.label ?? slug}
    aria-hidden="true"
  >
    {#if kind === 'agent'}
      <Bot class="size-2.5" />
    {:else}
      <Terminal class="size-2.5" />
    {/if}
  </span>
{/if}
