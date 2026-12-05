<script lang="ts">
  import { Badge, HStack } from '@cloudvoyant/helical-svelte'
  import { iconRailClass, railLinkVariants, topBarClass } from './styles.js'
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

<div class="flex min-h-screen flex-col bg-background text-foreground">
  <header class={topBarClass}>
    <HStack class="items-center gap-3">
      <a href={basePath} class="text-sm font-semibold tracking-tight text-foreground">Difflab</a>

      {#if mode === 'cloud'}
        <span class="text-xs text-muted-foreground" data-testid="account-switcher">
          {#if accounts.length > 1}
            {#each accounts as account (account.slug)}
              <a
                href={`/${encodeURIComponent(account.slug)}/${encodeURIComponent(workspaceKey)}`}
                class={account.slug === owner
                  ? 'mr-2 font-medium text-foreground underline'
                  : 'mr-2 hover:text-foreground'}
              >
                {account.slug}
              </a>
            {/each}
          {:else}
            {owner}
          {/if}
        </span>
      {/if}

      <span class="text-muted-foreground">/</span>

      <span class="text-sm font-medium text-foreground">
        {workspaceName} ({workspaceKey})
      </span>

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

  <div class="flex flex-1">
    <aside class={iconRailClass} aria-label="Workspace sections">
      {#each navItems as item (item.id)}
        <a
          href={`${basePath}${item.suffix}`}
          class={railLinkVariants({ active: activeSection === item.id })}
          aria-current={activeSection === item.id ? 'page' : undefined}
        >
          {item.label}
        </a>
      {/each}
    </aside>

    <main class="flex-1 overflow-auto p-6">
      {@render children()}
    </main>
  </div>
</div>
