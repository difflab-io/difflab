<!-- Linear-style right drawer anchored inside a content pane (below topnav/toolbars) that keeps the underlying pane scrollable. -->
<script lang="ts">
  import type { Snippet } from 'svelte'
  import { paneDrawerStyles } from './styles.js'

  export type PaneDrawerProps = {
    /** Whether the right detail drawer is visible. */
    open: boolean
    /** Accessible label for the drawer region. */
    ariaLabel?: string
    /** CSS width used for both the drawer panel and right scroll-clearance padding. */
    width?: string
    /** Optional extra class names on the outer pane host container. */
    class?: string
    /** Optional extra class names on the scrollable main content wrapper. */
    contentClass?: string
    /** Called when the user presses Escape while the drawer is open. */
    onClose?: () => void
    /** Main pane body (e.g. a data table or chart canvas) that remains scrollable when open. */
    children: Snippet
    /** Drawer body rendered on the right edge of the pane when `open` is true. */
    drawer?: Snippet
  }

  let {
    open,
    ariaLabel = 'Detail drawer',
    width = '28rem',
    class: hostClass = '',
    contentClass = '',
    onClose,
    children,
    drawer,
  }: PaneDrawerProps = $props()

  function handleWindowKeydown(event: KeyboardEvent) {
    if (open && event.key === 'Escape') {
      onClose?.()
    }
  }
</script>

<svelte:window onkeydown={handleWindowKeydown} />

<div class={`${paneDrawerStyles.host} ${hostClass}`.trim()}>
  <div class={`${paneDrawerStyles.content} ${contentClass}`.trim()}>
    <div style={open ? `padding-right: min(${width}, 100%);` : undefined}>
      {@render children()}
    </div>
  </div>

  {#if open && drawer}
    <aside class={paneDrawerStyles.drawer} style={`max-width: ${width};`} aria-label={ariaLabel}>
      {@render drawer()}
    </aside>
  {/if}
</div>
