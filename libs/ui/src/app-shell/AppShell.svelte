<script lang="ts">
  import {
    Badge,
    HStack,
    Sidebar,
    SidebarContent,
    SidebarFooter,
    SidebarGroup,
    SidebarInset,
    SidebarMenu,
    SidebarMenuLink,
    SidebarProvider,
    SidebarRail,
    SidebarTrigger,
  } from '@cloudvoyant/helical-svelte'
  import { topBarClass } from './styles.js'
  import type { AppShellProps, ShellSection } from './types.js'

  let {
    mode,
    owner,
    workspaceKey,
    workspaceName,
    visibility,
    activeSection,
    accounts = [],
    workspaces = [],
    userLabel = null,
    children,
  }: AppShellProps = $props()

  const basePath = $derived(`/${encodeURIComponent(owner)}/${encodeURIComponent(workspaceKey)}`)

  const navItems: ReadonlyArray<{ id: ShellSection; label: string; suffix: string }> = [
    { id: 'home', label: 'Home', suffix: '' },
    { id: 'plans', label: 'Plans', suffix: '/plans' },
    { id: 'flows', label: 'Flows', suffix: '/flows' },
    { id: 'reviews', label: 'Reviews', suffix: '/reviews' },
  ]
</script>

{#snippet sectionIcon(section: ShellSection)}
  {#if section === 'home'}
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      class="size-4 shrink-0"
      aria-hidden="true"
    >
      <path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8" />
      <path
        d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"
      />
    </svg>
  {:else if section === 'plans'}
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      class="size-4 shrink-0"
      aria-hidden="true"
    >
      <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
      <path d="M14 2v4a2 2 0 0 0 2 2h4" />
      <path d="M10 9H8" />
      <path d="M16 13H8" />
      <path d="M16 17H8" />
    </svg>
  {:else if section === 'flows'}
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      class="size-4 shrink-0"
      aria-hidden="true"
    >
      <rect width="8" height="8" x="3" y="3" rx="2" />
      <path d="M7 11v4a2 2 0 0 0 2 2h4" />
      <rect width="8" height="8" x="13" y="13" rx="2" />
    </svg>
  {:else}
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      class="size-4 shrink-0"
      aria-hidden="true"
    >
      <circle cx="18" cy="18" r="3" />
      <circle cx="6" cy="6" r="3" />
      <path d="M13 6h3a2 2 0 0 1 2 2v7" />
      <line x1="6" x2="6" y1="9" y2="21" />
    </svg>
  {/if}
{/snippet}

{#snippet profileIcon()}
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    class="size-4 shrink-0"
    aria-hidden="true"
  >
    <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
    <circle cx="12" cy="7" r="4" />
  </svg>
{/snippet}

<SidebarProvider defaultOpen={false} class="min-h-screen bg-background text-foreground">
  <Sidebar side="left" collapsible="icon" aria-label="Workspace sections">
    <SidebarContent>
      <SidebarGroup>
        <SidebarMenu>
          {#each navItems as item (item.id)}
            <SidebarMenuLink
              href={`${basePath}${item.suffix}`}
              isActive={activeSection === item.id}
              tooltip={item.label}
              aria-label={item.label}
            >
              {#snippet icon()}
                {@render sectionIcon(item.id)}
              {/snippet}
              {item.label}
            </SidebarMenuLink>
          {/each}
        </SidebarMenu>
      </SidebarGroup>
    </SidebarContent>

    {#if userLabel}
      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuLink href="/user/profile" tooltip={userLabel} aria-label="Profile">
            {#snippet icon()}
              {@render profileIcon()}
            {/snippet}
            {userLabel}
          </SidebarMenuLink>
        </SidebarMenu>
      </SidebarFooter>
    {/if}

    <SidebarRail />
  </Sidebar>

  <SidebarInset class="flex min-h-screen flex-1 flex-col">
    <header class={topBarClass}>
      <HStack class="items-center gap-3">
        <SidebarTrigger aria-label="Toggle sidebar" />
        <a href={basePath} class="text-sm font-semibold tracking-tight text-foreground">
          Difflab
        </a>

        {#if mode === 'cloud'}
          <span class="text-muted-foreground">/</span>
          <span class="text-sm font-medium text-foreground" data-testid="account-switcher">
            {owner}
          </span>
          {#if accounts.some((a) => a.slug !== owner && a.defaultWorkspaceKey)}
            <nav aria-label="Switch account" class="flex items-center gap-1 text-xs">
              {#each accounts as account (account.slug)}
                {#if account.slug !== owner && account.defaultWorkspaceKey}
                  <a
                    href={`/${encodeURIComponent(account.slug)}/${encodeURIComponent(account.defaultWorkspaceKey)}`}
                    class="rounded px-1.5 py-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    {account.slug}
                  </a>
                {/if}
              {/each}
            </nav>
          {/if}
        {/if}

        <span class="text-muted-foreground">/</span>

        <a href={basePath} class="text-sm font-medium text-foreground hover:underline">
          {workspaceName} ({workspaceKey})
        </a>

        {#if workspaces.length > 1}
          <nav aria-label="Workspaces" class="ml-2 flex items-center gap-1.5 text-xs">
            {#each workspaces as ws (ws.key)}
              {#if ws.key !== workspaceKey}
                <a
                  href={`/${encodeURIComponent(owner)}/${encodeURIComponent(ws.key)}`}
                  class="rounded px-1.5 py-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  {ws.key}
                </a>
              {/if}
            {/each}
          </nav>
        {/if}
      </HStack>

      <HStack class="items-center gap-2">
        {#if mode === 'cloud'}
          <Badge variant="outline">{visibility}</Badge>
        {/if}
        <Badge variant="outline">Read-only</Badge>
        {#if userLabel}
          <a
            href="/user/profile"
            class="rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            {userLabel}
          </a>
        {/if}
      </HStack>
    </header>

    <main class="flex-1 overflow-auto p-6">
      {@render children()}
    </main>
  </SidebarInset>
</SidebarProvider>
