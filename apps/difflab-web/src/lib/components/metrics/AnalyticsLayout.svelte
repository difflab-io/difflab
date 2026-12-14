<!-- Composable analytics page layout built on Helical Col/Row/HStack/VStack/Container and right offcanvas Sidebar. -->
<script lang="ts">
  import {
    Col,
    Container,
    HStack,
    Row,
    Sidebar,
    SidebarProvider,
    VStack,
  } from '@cloudvoyant/helical-svelte'
  import type { Snippet } from 'svelte'
  import { metricsStyles } from './styles.js'

  type Props = {
    toolbarLeft?: Snippet
    toolbarRight?: Snippet
    children: Snippet
    sidebar?: Snippet
    sidebarOpen?: boolean
    sidebarLabel?: string
    onSidebarOpenChange?: (open: boolean) => void
    footer?: Snippet
    footerLabel?: string
  }

  let {
    toolbarLeft,
    toolbarRight,
    children,
    sidebar,
    sidebarOpen = false,
    sidebarLabel = 'Detail panel',
    onSidebarOpenChange,
    footer,
    footerLabel = 'Series legend',
  }: Props = $props()
</script>

<Col class="min-h-0 flex-1">
  {#if toolbarLeft || toolbarRight}
    <Row class={metricsStyles.secondaryToolbar}>
      <HStack class="flex-wrap gap-2">
        {@render toolbarLeft?.()}
      </HStack>
      <HStack class="flex-wrap gap-2">
        {@render toolbarRight?.()}
      </HStack>
    </Row>
  {/if}

  <Row class="relative min-h-0 flex-1 overflow-hidden">
    <div class="min-w-0 flex-1 overflow-y-auto p-6">
      <Container class="max-w-none px-0">
        <VStack class={`${metricsStyles.pageContent} items-stretch`}>
          {@render children()}
        </VStack>
      </Container>
    </div>

    {#if sidebar}
      <SidebarProvider
        open={sidebarOpen}
        onOpenChange={onSidebarOpenChange}
        style="--sidebar-width: 28rem;"
        class="h-full min-h-0 w-auto"
      >
        <Sidebar
          collapsible="offcanvas"
          side="right"
          aria-label={sidebarLabel}
          class="absolute inset-y-0 h-full bg-card"
        >
          {@render sidebar()}
        </Sidebar>
      </SidebarProvider>
    {/if}
  </Row>

  {#if footer}
    <Row class={`${metricsStyles.bottomToolbar} justify-end`} aria-label={footerLabel}>
      {@render footer()}
    </Row>
  {/if}
</Col>
