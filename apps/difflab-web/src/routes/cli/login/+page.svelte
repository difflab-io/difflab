<script lang="ts">
  import {
    Button,
    Card,
    CardBody,
    CardDescription,
    CardHeader,
    CardTitle,
    Notice,
  } from '@cloudvoyant/helical-svelte'
  import { authClient } from '$lib/auth-client.js'
  import type { PageData } from './$types.js'

  let { data }: { data: PageData } = $props()

  let started = $state(false)
  let signInError = $state<string | null>(null)

  async function startOidcSignIn() {
    if (!data.returnTo) return
    signInError = null
    try {
      await authClient.signIn.social({
        provider: 'oidc',
        callbackURL: data.returnTo,
        errorCallbackURL: data.returnTo,
      })
    } catch (error) {
      signInError = error instanceof Error ? error.message : 'Unable to start sign-in.'
    }
  }

  $effect(() => {
    if (!started && data.status === 'unauthenticated' && !data.errorMessage && data.returnTo) {
      started = true
      void startOidcSignIn()
    }
  })
</script>

<div class="flex min-h-screen items-center justify-center bg-background px-4 py-12 text-foreground">
  <Card class="w-full max-w-md" data-testid="cli-login-card">
    <CardHeader>
      <CardTitle>Difflab CLI Sign In</CardTitle>
      <CardDescription>
        {#if data.status === 'error'}
          Unable to complete CLI authentication.
        {:else}
          Redirecting to your identity provider to sign in to the Difflab CLI.
        {/if}
      </CardDescription>
    </CardHeader>
    <CardBody class="flex flex-col gap-4">
      {#if data.errorMessage}
        <Notice variant="error" class="text-xs">{data.errorMessage}</Notice>
      {/if}
      {#if signInError}
        <Notice variant="error" class="text-xs">{signInError}</Notice>
      {/if}
      {#if data.status === 'unauthenticated'}
        <Button type="button" variant="solid" size="sm" onclick={startOidcSignIn}>
          Continue to Sign In
        </Button>
      {/if}
    </CardBody>
  </Card>
</div>
