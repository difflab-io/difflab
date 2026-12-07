<script lang="ts">
  import {
    Badge,
    Card,
    CardBody,
    CardDescription,
    CardHeader,
    CardTitle,
    HStack,
    VStack,
  } from '@cloudvoyant/helical-svelte'
  import { AuthCard } from '@difflab/ui'
  import { AppShell } from '$lib/components/index.js'
  import { authClient } from '$lib/auth-client.js'
  import type { PageData } from './$types.js'

  let { data }: { data: PageData } = $props()

  async function handleSignIn() {
    await authClient.signIn.social({
      provider: 'oidc',
      callbackURL: '/',
      errorCallbackURL: '/user/profile',
    })
  }

  async function handleSignOut() {
    await authClient.signOut()
    window.location.href = '/'
  }
</script>

<AppShell
  mode={data.mode}
  owner={data.owner}
  activeSection="profile"
  accounts={data.accounts}
  workspaces={data.workspaces}
  userLabel={data.userLabel}
>
  <VStack class="mx-auto max-w-lg gap-6 py-6">
    <AuthCard
      embedded
      mode={data.mode}
      authProvider={data.authProvider}
      authenticated={data.authenticated}
      user={data.user}
      errorMessage={data.errorMessage}
      onSignIn={handleSignIn}
      onSignOut={handleSignOut}
      class="w-full"
    />

    <Card data-testid="sync-status-card">
      <CardHeader>
        <HStack class="items-center justify-between gap-2">
          <CardTitle class="text-base">Sync Status</CardTitle>
          <Badge variant="outline">
            {data.syncStatus.mode === 'local' ? 'Local store' : data.syncStatus.storageBackend}
          </Badge>
        </HStack>
        <CardDescription>
          {#if data.syncStatus.mode === 'local'}
            Reading artifacts directly from your local Difflab home. Configure cloud mode and run
            <code class="font-mono">difflab sync</code> to synchronize with remote object storage.
          {:else}
            Brokered two-way sync via presigned URLs backed by PostgreSQL and remote object storage.
          {/if}
        </CardDescription>
      </CardHeader>
      <CardBody>
        <dl class="grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
          <dt class="text-muted-foreground">Storage backend</dt>
          <dd class="font-mono text-foreground">{data.syncStatus.storageBackend}</dd>

          {#if data.syncStatus.storageTarget}
            <dt class="text-muted-foreground">Location</dt>
            <dd class="truncate font-mono text-foreground" title={data.syncStatus.storageTarget}>
              {data.syncStatus.storageTarget}
            </dd>
          {/if}

          <dt class="text-muted-foreground">Workspaces</dt>
          <dd class="font-mono text-foreground">{data.syncStatus.workspaceCount}</dd>

          <dt class="text-muted-foreground">Indexed artifacts</dt>
          <dd class="font-mono text-foreground">{data.syncStatus.indexedArtifacts}</dd>

          <dt class="text-muted-foreground">Last activity</dt>
          <dd class="font-mono text-foreground">
            {data.syncStatus.lastSyncedAt ?? 'No synced artifacts yet'}
          </dd>
        </dl>
      </CardBody>
    </Card>
  </VStack>
</AppShell>
