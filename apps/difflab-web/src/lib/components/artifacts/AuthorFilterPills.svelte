<script lang="ts">
  import { HStack } from '@cloudvoyant/helical-svelte'
  import { inboxStyles } from '@difflab/ui'

  let {
    mode,
    authorFilter,
    mineHref,
    allHref,
  }: {
    mode: 'local' | 'cloud'
    authorFilter: 'mine' | 'all'
    mineHref: string
    allHref: string
  } = $props()
</script>

{#if mode === 'cloud'}
  <HStack class="ml-1 gap-0.5 border-l border-border pl-1.5" data-testid="author-filter">
    <a
      href={mineHref}
      class={inboxStyles.filterPill({ active: authorFilter === 'mine' })}
      aria-current={authorFilter === 'mine' ? 'true' : undefined}
    >
      Mine
    </a>
    <a
      href={allHref}
      class={inboxStyles.filterPill({ active: authorFilter === 'all' })}
      aria-current={authorFilter === 'all' ? 'true' : undefined}
    >
      All
    </a>
  </HStack>
{/if}
