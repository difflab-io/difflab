<script lang="ts">
  import {
    Card,
    CardBody,
    CardDescription,
    CardHeader,
    CardTitle,
  } from '@cloudvoyant/helical-svelte'
  import { AppShell, AuthCard } from '@difflab/ui'
  import { authClient } from '$lib/auth-client.js'
  import type { PageData } from './$types.js'

  let { data }: { data: PageData } = $props()

  async function handleSignIn() {
    await authClient.signIn.social({ provider: 'oidc', callbackURL: '/', errorCallbackURL: '/' })
  }

  async function handleSignOut() {
    await authClient.signOut()
    window.location.reload()
  }
</script>

{#if data.authenticated && !data.errorMessage}
  <AppShell
    mode={data.mode}
    owner={data.ownerHandle}
    workspaceKey="EMPTY"
    workspaceName="No workspaces yet"
    visibility="private"
    activeSection="home"
    userLabel={data.user?.name || data.user?.email || (data.mode === 'local' ? 'Local' : null)}
  >
    <Card class="max-w-xl">
      <CardHeader>
        <CardTitle>No workspaces yet</CardTitle>
        <CardDescription>
          {#if data.mode === 'local'}
            Initialize a repository in this Difflab home to browse plans, flows, and reviews.
          {:else}
            Create a workspace via the API or run <code class="font-mono">difflab sync</code> to publish
            artifacts here.
          {/if}
        </CardDescription>
      </CardHeader>
      <CardBody>
        <pre
          class="overflow-x-auto rounded border border-border bg-muted/40 p-3 font-mono text-xs text-foreground">{data.mode ===
          'local'
            ? 'difflab init MYPROJ'
            : 'difflab sync'}</pre>
      </CardBody>
    </Card>
  </AppShell>
{:else}
  <AuthCard
    mode={data.mode}
    authProvider={data.authProvider}
    authenticated={data.authenticated}
    user={data.user}
    errorMessage={data.errorMessage}
    onSignIn={handleSignIn}
    onSignOut={handleSignOut}
  />
{/if}
