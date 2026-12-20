<script lang="ts">
  import { Button } from '@cloudvoyant/helical-svelte'
  import {
    ActiveSandboxesCard,
    AppShell,
    ConnectedWorkstationsCard,
    SandboxesTopbarControls,
    WebhookListenersCard,
    WorkstationConfigCard,
    sandboxesStyles,
  } from '$lib/components/index.js'
  import type { ApiSandboxesOverview, ApiSandboxPolicy } from '$lib/server/api/dtos/runners.js'
  import type { ApiWebhookIntegrationBundle } from '$lib/server/api/dtos/webhooks.js'
  import { Laptop, RefreshCw } from 'lucide-svelte'
  import type { PageData } from './$types.js'

  let { data }: { data: PageData } = $props()

  const basePath = $derived(`/${encodeURIComponent(data.owner)}/sandboxes`)

  let overview = $state<ApiSandboxesOverview | null>(null)
  let webhookIntegrations = $state<ApiWebhookIntegrationBundle[]>([])
  let refreshing = $state(false)
  let refreshError = $state<string | null>(null)

  $effect(() => {
    overview = data.overview
    webhookIntegrations = data.webhookIntegrations
  })

  async function refreshOverview() {
    refreshing = true
    refreshError = null
    try {
      const [ovRes, whRes] = await Promise.all([
        fetch(`/api/sandboxes/overview?orgSlug=${encodeURIComponent(data.owner)}`),
        fetch(`/api/webhooks/integrations?orgSlug=${encodeURIComponent(data.owner)}`),
      ])
      if (ovRes.ok) {
        overview = (await ovRes.json()) as ApiSandboxesOverview
      } else {
        throw new Error(`Overview refresh failed (HTTP ${ovRes.status})`)
      }
      if (whRes.ok) {
        const whJson = (await whRes.json()) as { integrations: ApiWebhookIntegrationBundle[] }
        webhookIntegrations = whJson.integrations
      }
    } catch (error) {
      refreshError = error instanceof Error ? error.message : String(error)
    } finally {
      refreshing = false
    }
  }

  async function handleRetryJob(jobId: string, assignedTarget?: 'local' | 'remote') {
    refreshError = null
    const res = await fetch(`/api/sandboxes/dispatch/${encodeURIComponent(jobId)}/retry`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(assignedTarget ? { assignedTarget } : {}),
    })
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: { message?: string } }
      refreshError = err.error?.message || `Retry failed (HTTP ${res.status})`
      return
    }
    await refreshOverview()
  }

  async function handleDismissRunner(runnerId: string) {
    refreshError = null
    const res = await fetch(`/api/sandboxes/runners/${encodeURIComponent(runnerId)}`, {
      method: 'DELETE',
    })
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: { message?: string } }
      refreshError = err.error?.message || `Dismiss failed (HTTP ${res.status})`
      return
    }
    await refreshOverview()
  }

  function handlePolicySaved(saved: ApiSandboxPolicy) {
    if (overview) {
      overview = { ...overview, policy: saved }
    }
  }
</script>

<svelte:head>
  <title>Sandboxes · {data.owner} · Difflab</title>
</svelte:head>

<AppShell
  mode={data.mode}
  owner={data.owner}
  activeSection="sandboxes"
  accounts={data.accounts}
  workspaces={data.workspaces}
  userLabel={data.userLabel}
>
  {#snippet topbarCenter()}
    <SandboxesTopbarControls {basePath} tab={data.tab} />
  {/snippet}

  <div class={sandboxesStyles.page}>
    <div class={sandboxesStyles.headerRow}>
      <div class="flex items-center gap-3">
        <Laptop class="size-5 text-primary" aria-hidden="true" />
        <div>
          <h1 class="text-xl font-semibold">Sandboxes</h1>
          <p class="text-sm text-muted-foreground">
            {#if data.tab === 'active'}
              Online developer machines, remote sandboxes, and running flows for
              <span class="font-mono">{data.owner}</span>.
            {:else}
              Organization sandbox tools, runner policies, and webhook listeners for
              <span class="font-mono">{data.owner}</span>.
            {/if}
          </p>
        </div>
      </div>

      {#if data.tab === 'active'}
        <Button
          size="sm"
          variant="outline"
          disabled={refreshing}
          data-testid="refresh-sandboxes-button"
          onclick={() => void refreshOverview()}
        >
          <RefreshCw
            class={`mr-1.5 size-3.5 ${refreshing ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          {refreshing ? 'Refreshing...' : 'Refresh'}
        </Button>
      {/if}
    </div>

    {#if refreshError}
      <p class="text-xs text-destructive">{refreshError}</p>
    {/if}

    {#if data.tab === 'active'}
      <ConnectedWorkstationsCard
        owner={data.owner}
        workstations={overview?.connectedWorkstations ?? []}
        onDismissRunner={handleDismissRunner}
      />
      <ActiveSandboxesCard
        owner={data.owner}
        sandboxes={overview?.activeSandboxes ?? []}
        unassignedJobs={overview?.unassignedJobs ?? []}
        onRetryJob={handleRetryJob}
      />
    {:else}
      <WorkstationConfigCard
        owner={data.owner}
        policy={overview?.policy ?? null}
        onSaved={handlePolicySaved}
      />
      <WebhookListenersCard
        owner={data.owner}
        integrations={webhookIntegrations}
        onRefresh={refreshOverview}
      />
    {/if}
  </div>
</AppShell>
