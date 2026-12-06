<script lang="ts">
  import {
    Button,
    Card,
    CardBody,
    CardDescription,
    CardHeader,
    CardTitle,
    Field,
    FieldLabel,
    Input,
    Notice,
  } from '@cloudvoyant/helical-svelte'
  import { AppShell, AuthCard } from '@difflab/ui'
  import { authClient } from '$lib/auth-client.js'
  import type { PageData } from './$types.js'

  let { data }: { data: PageData } = $props()

  function suggestHandle(): string {
    const raw = data.user?.email?.split('@')[0] || data.user?.name || ''
    const cleaned = raw
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48)
    return cleaned.length >= 2 ? cleaned : ''
  }

  let handle = $state('')
  let initialized = $state(false)
  let submitting = $state(false)
  let onboardingError = $state<string | null>(null)

  $effect(() => {
    if (!initialized && data.authenticated && data.mode === 'cloud') {
      handle = suggestHandle()
      initialized = true
    }
  })

  async function handleSignIn() {
    await authClient.signIn.social({ provider: 'oidc', callbackURL: '/', errorCallbackURL: '/' })
  }

  async function handleSignOut() {
    await authClient.signOut()
    window.location.reload()
  }

  async function handleClaimPersonalHandle(event: SubmitEvent) {
    event.preventDefault()
    const normalized = handle.trim().toLowerCase()
    if (!normalized) {
      onboardingError = 'Choose a handle (2-48 lowercase letters, digits, or hyphens).'
      return
    }
    submitting = true
    onboardingError = null
    try {
      const response = await fetch('/api/users/me/personal-account', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ handle: normalized }),
      })
      const payload = (await response.json().catch(() => null)) as {
        organization?: { slug?: string }
        error?: string
        message?: string
      } | null
      if (!response.ok) {
        throw new Error(
          payload?.message || payload?.error || `Failed to claim handle (${response.status})`,
        )
      }
      const slug = payload?.organization?.slug || normalized
      window.location.href = `/${encodeURIComponent(slug)}`
    } catch (err) {
      onboardingError = err instanceof Error ? err.message : 'Failed to claim handle'
      submitting = false
    }
  }
</script>

{#if data.authenticated && !data.errorMessage}
  {#if data.mode === 'cloud'}
    <div
      class="flex min-h-screen items-center justify-center bg-background px-4 py-12 text-foreground"
    >
      <Card class="w-full max-w-md" data-testid="onboarding-claim-handle">
        <CardHeader>
          <CardTitle>Welcome to Difflab</CardTitle>
          <CardDescription>
            Choose your personal handle to create your personal workspace namespace.
          </CardDescription>
        </CardHeader>
        <CardBody>
          <form class="flex flex-col gap-4" onsubmit={handleClaimPersonalHandle}>
            <Field>
              <FieldLabel>Personal handle</FieldLabel>
              <Input
                size="sm"
                type="text"
                aria-label="Personal handle"
                placeholder="alice"
                value={handle}
                oninput={(event) => {
                  handle = event.currentTarget.value
                  onboardingError = null
                }}
              />
              <p class="mt-1 font-mono text-[11px] text-muted-foreground">
                /{handle.trim().toLowerCase() || 'your-handle'}
              </p>
            </Field>

            {#if onboardingError}
              <Notice variant="error" class="text-xs">{onboardingError}</Notice>
            {/if}

            <div class="flex items-center justify-between gap-2">
              <Button type="button" variant="text" size="sm" onclick={handleSignOut}>
                Sign out
              </Button>
              <Button type="submit" variant="solid" size="sm" disabled={submitting}>
                {submitting ? 'Creating account...' : 'Continue'}
              </Button>
            </div>
          </form>
        </CardBody>
      </Card>
    </div>
  {:else}
    <AppShell
      mode={data.mode}
      owner={data.ownerHandle}
      activeSection="home"
      userLabel={data.user?.name || data.user?.email || 'Local'}
    >
      <Card class="max-w-xl">
        <CardHeader>
          <CardTitle>No workspaces yet</CardTitle>
          <CardDescription>
            Initialize a repository in this Difflab home to browse plans, flows, and reviews.
          </CardDescription>
        </CardHeader>
        <CardBody>
          <pre
            class="overflow-x-auto rounded border border-border bg-muted/40 p-3 font-mono text-xs text-foreground">difflab init MYPROJ</pre>
        </CardBody>
      </Card>
    </AppShell>
  {/if}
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
