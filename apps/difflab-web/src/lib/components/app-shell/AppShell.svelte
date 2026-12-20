<script lang="ts">
  import { goto } from '$app/navigation'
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
  import { ForgeIcon, WorkspaceIcon, parseRepoRemote } from '@difflab/ui'
  import {
    BarChart3,
    Check,
    ChevronDown,
    ClipboardCheck,
    GitPullRequest,
    Laptop,
    User,
    Webhook,
    Workflow,
  } from 'lucide-svelte'
  import { DifflabLogo } from '../icons/index.js'
  import { appShellStyles } from './styles.js'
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
    repositories = [],
    visibility = null,
    activeSection,
    accounts = [],
    workspaces = [],
    userLabel = null,
    flush = false,
    topbarCenter,
    topbarActions,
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
    { id: 'metrics', label: 'Metrics', suffix: '/metrics' },
  ]

  const repoInfo = $derived(repoSlug ? parseRepoRemote(repoRemoteUrl, repoSlug) : null)
  const repoQuery = $derived(repoSlug ? `?repoFilter=${encodeURIComponent(repoSlug)}` : '')
  const activeNavItem = $derived(navItems.find((item) => item.id === activeSection) ?? navItems[0])
  const activeSuffix = $derived(activeNavItem?.suffix ?? '')

  let pendingSection = $state<ShellSection | null>(null)
  $effect(() => {
    void activeSection
    pendingSection = null
  })
  const effectiveActiveSection = $derived(pendingSection ?? activeSection)

  const activeWorkspaceOption = $derived(
    workspaceKey ? (workspaces.find((ws) => ws.key === workspaceKey) ?? null) : null,
  )
  const resolvedWorkspaceIcon = $derived(workspaceIcon ?? activeWorkspaceOption?.icon ?? null)
  const resolvedWorkspaceColor = $derived(workspaceColor ?? activeWorkspaceOption?.color ?? null)

  const ALL_WORKSPACES_VALUE = '__all_workspaces__'

  const workspaceSelectItems = $derived.by(() => {
    const base = workspaces.map((ws) => ({
      value: ws.key,
      label: ws.name || ws.key,
      key: ws.key,
      icon: ws.icon ?? null,
      color: ws.color ?? null,
    }))
    return [
      {
        value: ALL_WORKSPACES_VALUE,
        label: 'All workspaces',
        key: '',
        icon: null,
        color: null,
      },
      ...base,
    ]
  })

  const ALL_REPOS_VALUE = '__all__'

  const repoSelectItems = $derived.by(() => {
    const items: Array<{
      value: string
      label: string
      forge: ReturnType<typeof parseRepoRemote>['forge'] | null
    }> = [{ value: ALL_REPOS_VALUE, label: 'All repositories', forge: null }]
    const seen = new Set<string>()
    for (const repo of repositories) {
      if (seen.has(repo.slug)) continue
      seen.add(repo.slug)
      const parsed = parseRepoRemote(repo.remoteUrl, repo.slug)
      items.push({ value: repo.slug, label: parsed.displayName, forge: parsed.forge })
    }
    if (repoSlug && !seen.has(repoSlug)) {
      const parsed = parseRepoRemote(repoRemoteUrl, repoSlug)
      items.push({ value: repoSlug, label: parsed.displayName, forge: parsed.forge })
    }
    return items
  })

  const PRESERVED_QUERY_KEYS = [
    'author',
    'granularity',
    'from',
    'to',
    'mine',
    'ownerType',
    'executorType',
    'harness',
    'model',
    'slice',
    'tab',
  ] as const

  function preservedQueryParams(includeRepo: boolean): string {
    const current = new URLSearchParams(window.location.search)
    const next = new URLSearchParams()
    for (const key of PRESERVED_QUERY_KEYS) {
      const v = current.get(key)
      if (v) next.set(key, v)
    }
    if (includeRepo) {
      const repo = current.get('repoFilter')
      if (repo) next.set('repoFilter', repo)
    }
    const qs = next.toString()
    return qs ? `?${qs}` : ''
  }

  function handleWorkspaceSelect(details: { value: string[] }) {
    const nextKey = details.value[0]
    if (!nextKey) return
    const targetSuffix =
      activeSection === 'webhooks' || activeSection === 'sandboxes' || activeSection === 'profile'
        ? ''
        : activeSuffix
    const qs = preservedQueryParams(false)
    if (nextKey === ALL_WORKSPACES_VALUE) {
      if (!workspaceKey) return
      void goto(`${ownerPath}${targetSuffix}${qs}`)
      return
    }
    if (nextKey === workspaceKey) return
    void goto(`${ownerPath}/${encodeURIComponent(nextKey)}${targetSuffix}${qs}`)
  }

  function handleRepoSelect(details: { value: string[] }) {
    const nextValue = details.value[0]
    if (!nextValue) return
    const nextSlug = nextValue === ALL_REPOS_VALUE ? null : nextValue
    if (nextSlug === (repoSlug ?? null)) return
    const currentParams = new URLSearchParams(window.location.search)
    const nextParams = new URLSearchParams()
    for (const key of PRESERVED_QUERY_KEYS) {
      const v = currentParams.get(key)
      if (v) nextParams.set(key, v)
    }
    if (nextSlug) nextParams.set('repoFilter', nextSlug)
    const qs = nextParams.toString()
    void goto(`${basePath}${activeSuffix}${qs ? `?${qs}` : ''}`)
  }
</script>

{#snippet sectionIcon(section: ShellSection)}
  {#if section === 'home'}
    <DifflabLogo class="size-6!" />
  {:else if section === 'plans'}
    <ClipboardCheck class="size-4 shrink-0" aria-hidden="true" />
  {:else if section === 'flows'}
    <Workflow class="size-4 shrink-0" aria-hidden="true" />
  {:else if section === 'webhooks'}
    <Webhook class="size-4 shrink-0" aria-hidden="true" />
  {:else if section === 'sandboxes'}
    <Laptop class="size-4 shrink-0" aria-hidden="true" />
  {:else if section === 'metrics'}
    <BarChart3 class="size-4 shrink-0" aria-hidden="true" />
  {:else}
    <GitPullRequest class="size-4 shrink-0" aria-hidden="true" />
  {/if}
{/snippet}

{#snippet profileIcon()}
  <User class="size-4 shrink-0" aria-hidden="true" />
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
              isActive={effectiveActiveSection === item.id}
              tooltip={item.label}
              aria-label={item.label}
              class={item.id === 'home' ? 'group-data-[collapsible=icon]:p-1!' : undefined}
              onclick={() => {
                if (item.id !== activeSection) pendingSection = item.id
              }}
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

    {#if hasRealOwner || userLabel}
      <SidebarFooter>
        <SidebarMenu>
          {#if hasRealOwner}
            <SidebarMenuLink
              href={`${ownerPath}/webhooks`}
              isActive={effectiveActiveSection === 'webhooks'}
              tooltip="Webhooks"
              aria-label="Webhooks"
              onclick={() => {
                if (activeSection !== 'webhooks') pendingSection = 'webhooks'
              }}
            >
              {#snippet icon()}
                {@render sectionIcon('webhooks')}
              {/snippet}
              Webhooks
            </SidebarMenuLink>
            <SidebarMenuLink
              href={`${ownerPath}/sandboxes`}
              isActive={effectiveActiveSection === 'sandboxes'}
              tooltip="Sandboxes"
              aria-label="Sandboxes"
              onclick={() => {
                if (activeSection !== 'sandboxes') pendingSection = 'sandboxes'
              }}
            >
              {#snippet icon()}
                {@render sectionIcon('sandboxes')}
              {/snippet}
              Sandboxes
            </SidebarMenuLink>
          {/if}
          {#if userLabel}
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
          {/if}
        </SidebarMenu>
      </SidebarFooter>
    {/if}
  </Sidebar>

  <SidebarInset class="flex h-screen min-w-0 flex-1 flex-col overflow-hidden">
    <header class={appShellStyles.topBar}>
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

        {#if workspaceKey || (hasRealOwner && workspaces.length > 0)}
          <span class="text-xs text-muted-foreground" aria-hidden="true">&gt;</span>
          {#if workspaceSelectItems.length > 1}
            <Select
              items={workspaceSelectItems}
              value={[workspaceKey ?? ALL_WORKSPACES_VALUE]}
              size="sm"
              onValueChange={handleWorkspaceSelect}
              class="w-auto min-w-0"
            >
              <SelectTrigger
                aria-label="Select workspace"
                class="h-6 w-auto min-w-0 gap-1.5 rounded-sm border-0 bg-transparent px-1.5 text-xs font-medium text-foreground shadow-none hover:bg-accent hover:text-accent-foreground"
              >
                {#if workspaceKey}
                  <WorkspaceIcon
                    icon={resolvedWorkspaceIcon}
                    color={resolvedWorkspaceColor}
                    size={13}
                  />
                {/if}
                <SelectValue
                  placeholder={workspaceKey ? (workspaceName ?? workspaceKey) : 'All workspaces'}
                />
                <SelectIndicator>
                  <ChevronDown class="size-3.5 text-muted-foreground" aria-hidden="true" />
                </SelectIndicator>
              </SelectTrigger>
              <SelectContent class="min-w-44">
                {#each workspaceSelectItems as item (item.value)}
                  <SelectItem {item} class="justify-between gap-3">
                    <span class="inline-flex min-w-0 items-center gap-1.5">
                      {#if item.key}
                        <WorkspaceIcon icon={item.icon} color={item.color} size={13} />
                      {/if}
                      <SelectItemText class="truncate">{item.label}</SelectItemText>
                    </span>
                    {#if item.key}
                      <span class="ml-auto shrink-0 font-mono text-[10px] text-muted-foreground">
                        {item.key}
                      </span>
                    {/if}
                    <SelectItemIndicator>
                      <Check class="size-3.5" aria-hidden="true" />
                    </SelectItemIndicator>
                  </SelectItem>
                {/each}
              </SelectContent>
            </Select>
          {:else if workspaceKey}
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

        {#if workspaceKey && repoSelectItems.length > 1}
          <span class="text-xs text-muted-foreground" aria-hidden="true">&gt;</span>
          <Select
            items={repoSelectItems}
            value={[repoSlug ?? ALL_REPOS_VALUE]}
            size="sm"
            onValueChange={handleRepoSelect}
            class="w-auto min-w-0"
          >
            <SelectTrigger
              aria-label="Select repository"
              class="h-6 w-auto min-w-0 gap-1.5 rounded-sm border-0 bg-transparent px-1.5 text-xs font-medium text-foreground shadow-none hover:bg-accent hover:text-accent-foreground"
            >
              {#if repoInfo}
                <ForgeIcon forge={repoInfo.forge} size={13} />
              {/if}
              <SelectValue placeholder={repoInfo?.displayName ?? 'All repositories'} />
              <SelectIndicator>
                <ChevronDown class="size-3.5 text-muted-foreground" aria-hidden="true" />
              </SelectIndicator>
            </SelectTrigger>
            <SelectContent class="min-w-48">
              {#each repoSelectItems as item (item.value)}
                <SelectItem {item} class="justify-between gap-3">
                  <span class="inline-flex min-w-0 items-center gap-1.5">
                    {#if item.forge}
                      <ForgeIcon forge={item.forge} size={13} />
                    {/if}
                    <SelectItemText class="truncate">{item.label}</SelectItemText>
                  </span>
                  <SelectItemIndicator>
                    <Check class="size-3.5" aria-hidden="true" />
                  </SelectItemIndicator>
                </SelectItem>
              {/each}
            </SelectContent>
          </Select>
        {/if}
      </HStack>

      {#if topbarCenter}
        <div class="absolute left-1/2 -translate-x-1/2">
          {@render topbarCenter()}
        </div>
      {/if}

      <HStack class="items-center gap-2">
        {#if topbarActions}
          {@render topbarActions()}
        {/if}
        {#if mode === 'cloud' && visibility}
          <Badge variant="outline">{visibility}</Badge>
        {/if}
        {#if !topbarActions}
          <Badge variant="outline">Read-only</Badge>
        {/if}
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
