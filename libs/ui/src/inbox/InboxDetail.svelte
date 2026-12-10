<script lang="ts">
  import { Col, Row } from '@cloudvoyant/helical-svelte'
  import InboxContentToolbar from './InboxContentToolbar.svelte'
  import { inboxStyles } from './styles.js'
  import type { InboxDetailProps } from './types.js'

  let { contentTabs, contentToolbarActions, rightSidebar, children }: InboxDetailProps = $props()
</script>

<Col class={inboxStyles.detailColumn}>
  <InboxContentToolbar tabs={contentTabs} actions={contentToolbarActions} />

  <Row class="min-h-0 flex-1 overflow-hidden">
    <section class={inboxStyles.detailPane}>
      {@render children()}
    </section>

    {#if rightSidebar}
      {@render rightSidebar()}
    {/if}
  </Row>
</Col>
