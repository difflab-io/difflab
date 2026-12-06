<script lang="ts">
  import {
    Badge,
    HStack,
    LightSwitch,
    Select,
    SelectContent,
    SelectIndicator,
    SelectItem,
    SelectItemIndicator,
    SelectItemText,
    SelectTrigger,
    SelectValue,
    Sidebar,
    SidebarContent,
    SidebarFooter,
    SidebarGroup,
    SidebarInset,
    SidebarMenu,
    SidebarMenuLink,
    SidebarProvider,
    themeService,
  } from '@cloudvoyant/helical-svelte'
  import { ForgeIcon, parseRepoRemote } from '../repo-forge/index.js'
  import { WorkspaceIcon } from '../workspace-appearance/index.js'
  import { topBarClass } from './styles.js'
  import type { AppShellProps, ShellSection } from './types.js'

  let {
    mode,
    owner,
    workspaceKey = null,
    workspaceName = null,
    workspaceIcon = null,
    workspaceColor = null,
    repoSlug = null,
    repoRemoteUrl = null,
    visibility = null,
    activeSection,
    accounts = [],
    workspaces = [],
    userLabel = null,
    flush = false,
    children,
  }: AppShellProps = $props()

  const hasRealOwner = $derived(Boolean(owner) && owner !== 'account')
  const ownerPath = $derived(hasRealOwner ? `/${encodeURIComponent(owner)}` : '/')
  const basePath = $derived(
    hasRealOwner && workspaceKey ? `${ownerPath}/${encodeURIComponent(workspaceKey)}` : ownerPath,
  )

  const navItems: ReadonlyArray<{ id: ShellSection; label: string; suffix: string }> = [
    { id: 'home', label: 'Difflab', suffix: '' },
    { id: 'plans', label: 'Plans', suffix: '/plans' },
    { id: 'reviews', label: 'Reviews', suffix: '/reviews' },
    { id: 'flows', label: 'Flows', suffix: '/flows' },
  ]

  const repoInfo = $derived(repoSlug ? parseRepoRemote(repoRemoteUrl, repoSlug) : null)
  const repoQuery = $derived(repoSlug ? `?repoFilter=${encodeURIComponent(repoSlug)}` : '')
  const activeNavItem = $derived(navItems.find((item) => item.id === activeSection) ?? navItems[0])
  const activeSuffix = $derived(activeNavItem?.suffix ?? '')

  const activeWorkspaceOption = $derived(
    workspaceKey ? (workspaces.find((ws) => ws.key === workspaceKey) ?? null) : null,
  )
  const resolvedWorkspaceIcon = $derived(workspaceIcon ?? activeWorkspaceOption?.icon ?? null)
  const resolvedWorkspaceColor = $derived(workspaceColor ?? activeWorkspaceOption?.color ?? null)

  const workspaceSelectItems = $derived(
    workspaces.map((ws) => ({
      value: ws.key,
      label: ws.name || ws.key,
      key: ws.key,
      icon: ws.icon ?? null,
      color: ws.color ?? null,
    })),
  )

  function handleWorkspaceSelect(details: { value: string[] }) {
    const nextKey = details.value[0]
    if (!nextKey || nextKey === workspaceKey) return
    window.location.href = `${ownerPath}/${encodeURIComponent(nextKey)}${activeSuffix}`
  }
</script>

{#snippet sectionIcon(section: ShellSection)}
  {#if section === 'home'}
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="var(--primary-foreground)"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
      class="size-6! shrink-0"
      aria-hidden="true"
    >
      <rect
        x="2.75"
        y="2.75"
        width="18.5"
        height="18.5"
        rx="3.25"
        transform="rotate(45 12 12)"
        fill="var(--primary)"
        stroke="none"
      />
      <line x1="7.4" y1="9.25" x2="10.2" y2="9.25" />
      <line x1="12.6" y1="9.25" x2="13.7" y2="9.25" />
      <line x1="16.1" y1="9.25" x2="18.8" y2="9.25" />
      <path d="M7.5 15.5c2.2 0 3.9-1.5 3.9-5.05" />
      <path d="M14.9 10.45v3.4a1.65 1.65 0 0 0 1.65 1.65h.35" />
      <circle cx="6.2" cy="9.25" r="1.15" fill="var(--primary)" />
      <circle cx="6.2" cy="15.5" r="1.15" fill="var(--primary)" />
      <circle cx="11.4" cy="9.25" r="1.15" fill="var(--primary)" />
      <circle cx="14.9" cy="9.25" r="1.15" fill="var(--primary)" />
      <circle cx="18.1" cy="15.5" r="1.15" fill="var(--primary)" />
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

<SidebarProvider
  open={false}
  onOpenChange={() => {}}
  class="h-screen overflow-hidden bg-background text-foreground"
>
  <Sidebar side="left" collapsible="icon" aria-label="Workspace sections">
    <SidebarContent>
      <SidebarGroup>
        <SidebarMenu>
          {#each navItems as item (item.id)}
            <SidebarMenuLink
              href={item.id === 'home' || !hasRealOwner
                ? '/'
                : `${basePath}${item.suffix}${repoQuery}`}
              isActive={activeSection === item.id}
              tooltip={item.label}
              aria-label={item.label}
              class={item.id === 'home' ? 'group-data-[collapsible=icon]:p-1!' : undefined}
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
          <SidebarMenuLink
            href="/user/profile"
            isActive={activeSection === 'profile'}
            tooltip={userLabel}
            aria-label="Profile"
          >
            {#snippet icon()}
              {@render profileIcon()}
            {/snippet}
            {userLabel}
          </SidebarMenuLink>
        </SidebarMenu>
      </SidebarFooter>
    {/if}
  </Sidebar>

  <SidebarInset class="flex h-screen min-w-0 flex-1 flex-col overflow-hidden">
    <header class={topBarClass}>
      <HStack class="items-center gap-2">
        <a
          href={ownerPath}
          class="text-sm font-medium text-foreground hover:underline"
          data-testid={mode === 'cloud' ? 'account-switcher' : undefined}
        >
          {owner}
        </a>

        {#if mode === 'cloud' && accounts.some((a) => a.slug !== owner)}
          <nav aria-label="Switch account" class="flex items-center gap-1 text-xs">
            {#each accounts as account (account.slug)}
              {#if account.slug !== owner}
                <a
                  href={`/${encodeURIComponent(account.slug)}`}
                  class="rounded px-1.5 py-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  {account.slug}
                </a>
              {/if}
            {/each}
          </nav>
        {/if}

        {#if workspaceKey}
          <span class="text-xs text-muted-foreground" aria-hidden="true">&gt;</span>
          {#if workspaceSelectItems.length > 1}
            <Select
              items={workspaceSelectItems}
              value={[workspaceKey]}
              size="sm"
              onValueChange={handleWorkspaceSelect}
              class="w-auto min-w-0"
            >
              <SelectTrigger
                aria-label="Select workspace"
                class="h-6 w-auto min-w-0 gap-1.5 rounded-sm border-0 bg-transparent px-1.5 text-xs font-medium text-foreground shadow-none hover:bg-accent hover:text-accent-foreground"
              >
                <WorkspaceIcon
                  icon={resolvedWorkspaceIcon}
                  color={resolvedWorkspaceColor}
                  size={13}
                />
                <SelectValue placeholder={workspaceName ?? workspaceKey} />
                <SelectIndicator />
              </SelectTrigger>
              <SelectContent class="min-w-44">
                {#each workspaceSelectItems as item (item.value)}
                  <SelectItem {item} class="justify-between gap-3">
                    <span class="inline-flex min-w-0 items-center gap-1.5">
                      <WorkspaceIcon icon={item.icon} color={item.color} size={13} />
                      <SelectItemText class="truncate">{item.label}</SelectItemText>
                    </span>
                    <span class="ml-auto inline-flex shrink-0 items-center gap-1.5">
                      <span class="font-mono text-[10px] text-muted-foreground">{item.key}</span>
                      <SelectItemIndicator />
                    </span>
                  </SelectItem>
                {/each}
              </SelectContent>
            </Select>
          {:else}
            <a
              href={basePath}
              class="inline-flex items-center gap-1.5 text-xs font-medium text-foreground hover:underline"
            >
              <WorkspaceIcon
                icon={resolvedWorkspaceIcon}
                color={resolvedWorkspaceColor}
                size={13}
              />
              <span>{workspaceName || workspaceKey}</span>
            </a>
          {/if}
        {/if}

        {#if repoSlug && repoInfo}
          <span class="text-xs text-muted-foreground" aria-hidden="true">&gt;</span>
          <a
            href={`${basePath}${repoQuery}`}
            class="inline-flex items-center gap-1.5 text-xs font-medium text-foreground hover:underline"
            title={repoRemoteUrl ?? repoSlug}
          >
            <ForgeIcon forge={repoInfo.forge} size={13} />
            <span>{repoInfo.displayName}</span>
          </a>
        {/if}
      </HStack>

      <HStack class="items-center gap-2">
        {#if mode === 'cloud' && visibility}
          <Badge variant="outline">{visibility}</Badge>
        {/if}
        <Badge variant="outline">Read-only</Badge>
        <LightSwitch
          mode={themeService.themeMode}
          onModeChange={(next) => themeService.setThemeMode(next)}
        />
      </HStack>
    </header>

    <div class={flush ? 'min-h-0 flex-1 overflow-hidden' : 'min-h-0 flex-1 overflow-auto p-6'}>
      {@render children()}
    </div>
  </SidebarInset>
</SidebarProvider>
