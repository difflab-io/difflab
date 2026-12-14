<!-- Renders a sourced brand SVG glyph for a known coding agent or harness slug. -->
<script lang="ts">
  import { resolveBrandSvgSpec } from './brand-paths.js'

  type Props = {
    slug: string
    size?: number
    color?: string | null
    class?: string
    title?: string
  }

  let { slug, size = 14, color = null, class: className = '', title }: Props = $props()

  const spec = $derived(resolveBrandSvgSpec(slug))
  const resolvedFill = $derived(spec?.defaultColor ?? color ?? 'currentColor')
</script>

{#if spec}
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox={spec.viewBox}
    width={size}
    height={size}
    fill={resolvedFill}
    class={`inline-block shrink-0 ${className}`.trim()}
    aria-hidden="true"
  >
    {#if title}
      <title>{title}</title>
    {/if}
    {#each spec.paths as p, i (`p-${i}`)}
      <path d={p.d} fill-rule={p.fillRule} clip-rule={p.fillRule} />
    {/each}
  </svg>
{/if}
