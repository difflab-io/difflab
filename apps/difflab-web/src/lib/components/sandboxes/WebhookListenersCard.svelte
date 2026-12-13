<script lang="ts">
  import { Badge, Button, Card } from '@cloudvoyant/helical-svelte'
  import { CheckCircle2, Clock, Plus, Send, Webhook } from 'lucide-svelte'
  import type { ApiWebhookIntegrationBundle } from '$lib/server/api/dtos/webhooks.js'
  import { sandboxesStyles } from './styles.js'

  type Props = {
    owner: string
    integrations: ApiWebhookIntegrationBundle[]
    onRefresh: () => Promise<void>
  }

  let { owner, integrations, onRefresh }: Props = $props()

  let newProvider = $state<'github' | 'linear'>('github')
  let creating = $state(false)
  let testingId = $state<string | null>(null)
  let createdSecret = $state<{ url: string; secret: string } | null>(null)
  let errorMsg = $state<string | null>(null)

  async function createIntegration() {
    creating = true
    errorMsg = null
    createdSecret = null
    try {
      const res = await fetch('/api/webhooks/integrations', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ orgSlug: owner, provider: newProvider }),
      })
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: { message?: string } }
        throw new Error(err.error?.message || `Create failed (HTTP ${res.status})`)
      }
      const data = (await res.json()) as { webhookUrl: string; signingSecret: string }
      createdSecret = { url: data.webhookUrl, secret: data.signingSecret }
      await onRefresh()
    } catch (error) {
      errorMsg = error instanceof Error ? error.message : String(error)
    } finally {
      creating = false
    }
  }

  async function sendTestPing(integrationId: string) {
    testingId = integrationId
    errorMsg = null
    try {
      const res = await fetch(
        `/api/webhooks/integrations/${encodeURIComponent(integrationId)}/test`,
        {
          method: 'POST',
        },
      )
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: { message?: string } }
        throw new Error(err.error?.message || `Test ping failed (HTTP ${res.status})`)
      }
      await onRefresh()
    } catch (error) {
      errorMsg = error instanceof Error ? error.message : String(error)
    } finally {
      testingId = null
    }
  }
</script>

<Card class={sandboxesStyles.card} data-testid="webhook-listeners-card">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <div class="flex items-center gap-2">
      <Webhook class="size-4 text-primary" aria-hidden="true" />
      <div>
        <h2 class="text-base font-medium">GitHub &amp; Linear Webhook Listeners</h2>
        <p class="text-xs text-muted-foreground">
          Verify inbound webhook signatures, inspect delivery health, and trigger flows
          automatically.
        </p>
      </div>
    </div>

    <div class="flex items-center gap-2">
      <select class={sandboxesStyles.select} aria-label="Webhook provider" bind:value={newProvider}>
        <option value="github">GitHub</option>
        <option value="linear">Linear</option>
      </select>
      <Button
        size="sm"
        variant="outline"
        disabled={creating}
        onclick={() => void createIntegration()}
      >
        <Plus class="mr-1 size-3.5" aria-hidden="true" />
        {creating ? 'Adding...' : 'Add listener'}
      </Button>
    </div>
  </div>

  {#if errorMsg}
    <p class="text-xs text-destructive">{errorMsg}</p>
  {/if}

  {#if createdSecret}
    <div class="rounded-md border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs">
      <p class="font-medium text-emerald-700 dark:text-emerald-400">
        Save this signing secret now (shown once):
      </p>
      <p class="mt-1 font-mono">URL: {createdSecret.url}</p>
      <p class="font-mono">Secret: {createdSecret.secret}</p>
    </div>
  {/if}

  {#if integrations.length === 0}
    <p class="text-sm text-muted-foreground">
      No webhook listeners configured yet. Add a GitHub or Linear listener to dispatch
      <span class="font-mono">autoreview</span>, <span class="font-mono">autoaddress</span>, or
      <span class="font-mono">autospec</span> flows automatically.
    </p>
  {:else}
    <div class="flex flex-col gap-3">
      {#each integrations as entry (entry.integration.id)}
        <div
          class={sandboxesStyles.machineItem}
          data-testid={`webhook-integration-${entry.integration.id}`}
        >
          <div class={sandboxesStyles.machineHeader}>
            <div class="flex flex-wrap items-center gap-2">
              <Badge variant="outline" class="font-mono uppercase"
                >{entry.integration.provider}</Badge
              >
              {#if entry.integration.verifiedAt}
                <Badge variant="outline" class={sandboxesStyles.statusOnline}>
                  <CheckCircle2 class="mr-1 size-3" aria-hidden="true" />
                  Verified
                </Badge>
              {:else}
                <Badge variant="outline" class={sandboxesStyles.statusWarn}>
                  <Clock class="mr-1 size-3" aria-hidden="true" />
                  Pending ping
                </Badge>
              {/if}
              <span class="font-mono text-xs text-muted-foreground">
                /api/webhooks/{entry.integration.provider}/{entry.integration.id}
              </span>
            </div>

            <Button
              size="sm"
              variant="outline"
              disabled={testingId === entry.integration.id}
              onclick={() => void sendTestPing(entry.integration.id)}
            >
              <Send class="mr-1 size-3" aria-hidden="true" />
              {testingId === entry.integration.id ? 'Pinging...' : 'Test ping'}
            </Button>
          </div>

          <div class="flex flex-wrap gap-3 text-xs text-muted-foreground">
            <span>Rules: {entry.rules.length}</span>
            <span>Deliveries: {entry.deliveries.length}</span>
            {#if entry.integration.lastDeliveryAt}
              <span class="font-mono">Last event: {entry.integration.lastEventType}</span>
            {/if}
          </div>

          {#if entry.deliveries.length > 0}
            <div class="flex flex-col gap-1.5 border-t border-border/60 pt-2">
              {#each entry.deliveries.slice(0, 5) as delivery (delivery.id)}
                <div
                  class={sandboxesStyles.flowRow}
                  data-testid={`webhook-delivery-${delivery.id}`}
                >
                  <div class="flex flex-wrap items-center gap-2 font-mono">
                    <span>{delivery.eventType}</span>
                    <Badge variant="outline">{delivery.status}</Badge>
                    {#if delivery.externalRef}
                      <span class="text-muted-foreground">{delivery.externalRef}</span>
                    {/if}
                  </div>
                  <div class="font-mono text-[11px] text-muted-foreground">
                    {#if delivery.dispatchJobId}
                      job: {delivery.dispatchJobId}
                    {:else}
                      {delivery.deliveryKey}
                    {/if}
                  </div>
                </div>
              {/each}
            </div>
          {/if}
        </div>
      {/each}
    </div>
  {/if}
</Card>
