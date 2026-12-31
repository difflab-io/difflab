<script lang="ts">
  import { Badge, Button, Card } from '@cloudvoyant/helical-svelte'
  import { CheckCircle2, Clock, Plus, RotateCw, Send, Webhook } from 'lucide-svelte'
  import type { CreatedWebhookSecret } from './presenter.svelte.js'
  import { webhooksStyles } from './styles.js'
  import type { WebhookIntegrationViewModel } from './view-models/index.js'

  type Props = {
    integrations: WebhookIntegrationViewModel[]
    creating: boolean
    testingId: string | null
    replayingId?: string | null
    createdSecret: CreatedWebhookSecret | null
    errorMsg: string | null
    onCreate: (provider: 'github' | 'linear' | 'standard') => Promise<void>
    onTestPing: (integrationId: string) => Promise<void>
    onReplay?: (deliveryId: string) => Promise<void>
  }

  let {
    integrations,
    creating,
    testingId,
    replayingId = null,
    createdSecret,
    errorMsg,
    onCreate,
    onTestPing,
    onReplay,
  }: Props = $props()

  let newProvider = $state<'github' | 'linear' | 'standard'>('github')
</script>

<Card class={webhooksStyles.card} data-testid="webhook-listeners-card">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <div class="flex items-center gap-2">
      <Webhook class="size-4 text-primary" aria-hidden="true" />
      <div>
        <h2 class="text-base font-medium">GitHub, Linear &amp; Standard Webhook Listeners</h2>
        <p class="text-xs text-muted-foreground">
          Verify inbound webhook signatures, inspect delivery health, suppress bot echoes, and
          replay deliveries.
        </p>
      </div>
    </div>

    <div class="flex items-center gap-2">
      <select class={webhooksStyles.select} aria-label="Webhook provider" bind:value={newProvider}>
        <option value="github">GitHub</option>
        <option value="linear">Linear</option>
        <option value="standard">Standard Webhooks</option>
      </select>
      <Button
        size="sm"
        variant="outline"
        disabled={creating}
        onclick={() => void onCreate(newProvider)}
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
      {#each integrations as entry (entry.id)}
        <div class={webhooksStyles.listenerItem} data-testid={`webhook-integration-${entry.id}`}>
          <div class={webhooksStyles.listenerHeader}>
            <div class="flex flex-wrap items-center gap-2">
              <Badge variant="outline" class="font-mono uppercase">{entry.provider}</Badge>
              {#if entry.verified}
                <Badge variant="outline" class={webhooksStyles.statusVerified}>
                  <CheckCircle2 class="mr-1 size-3" aria-hidden="true" />
                  Verified
                </Badge>
              {:else}
                <Badge variant="outline" class={webhooksStyles.statusPending}>
                  <Clock class="mr-1 size-3" aria-hidden="true" />
                  Pending ping
                </Badge>
              {/if}
              <span class="font-mono text-xs text-muted-foreground">{entry.endpointPath}</span>
            </div>

            <Button
              size="sm"
              variant="outline"
              disabled={testingId === entry.id}
              onclick={() => void onTestPing(entry.id)}
            >
              <Send class="mr-1 size-3" aria-hidden="true" />
              {testingId === entry.id ? 'Pinging...' : 'Test ping'}
            </Button>
          </div>

          <div class="flex flex-wrap gap-3 text-xs text-muted-foreground">
            <span>Rules: {entry.ruleCount}</span>
            <span>Deliveries: {entry.deliveryCount}</span>
            {#if entry.lastEventType}
              <span class="font-mono">Last event: {entry.lastEventType}</span>
            {/if}
          </div>

          {#if entry.recentDeliveries.length > 0}
            <div class="flex flex-col gap-1.5 border-t border-border/60 pt-2">
              {#each entry.recentDeliveries as delivery (delivery.id)}
                <div
                  class={webhooksStyles.deliveryRow}
                  data-testid={`webhook-delivery-${delivery.id}`}
                >
                  <div class="flex flex-wrap items-center gap-2 font-mono">
                    <span>{delivery.eventType}</span>
                    <Badge variant="outline">{delivery.status}</Badge>
                    {#if delivery.suppressedReason}
                      <Badge variant="outline" data-testid={`webhook-suppressed-${delivery.id}`}
                        >{delivery.suppressedReason}</Badge
                      >
                    {/if}
                    {#if delivery.externalRef}
                      <span class="text-muted-foreground">{delivery.externalRef}</span>
                    {/if}
                  </div>
                  <div class="flex items-center gap-2 font-mono text-[11px] text-muted-foreground">
                    <span>{delivery.detailLabel}</span>
                    {#if onReplay && delivery.canReplay}
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={replayingId === delivery.id}
                        data-testid={`replay-delivery-${delivery.id}`}
                        onclick={() => void onReplay(delivery.id)}
                      >
                        <RotateCw class="mr-1 size-3" aria-hidden="true" />
                        {replayingId === delivery.id ? 'Replaying...' : 'Replay'}
                      </Button>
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
