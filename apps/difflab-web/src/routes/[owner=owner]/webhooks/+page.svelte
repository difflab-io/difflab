<script lang="ts">
  import { Button } from '@cloudvoyant/helical-svelte'
  import {
    AppShell,
    WebhookListenersCard,
    WebhooksPresenter,
    webhooksStyles,
  } from '$lib/components/index.js'
  import { RefreshCw, Webhook } from 'lucide-svelte'
  import type { PageData } from './$types.js'

  let { data }: { data: PageData } = $props()

  const presenter = new WebhooksPresenter({
    owner: '',
    webhookIntegrations: [],
  })

  $effect(() => {
    presenter.hydrate({
      owner: data.owner,
      webhookIntegrations: data.webhookIntegrations,
    })
  })
</script>

<svelte:head>
  <title>Webhooks · {data.owner} · Difflab</title>
</svelte:head>

<AppShell
  mode={data.mode}
  owner={data.owner}
  activeSection="webhooks"
  accounts={data.accounts}
  workspaces={data.workspaces}
  userLabel={data.userLabel}
>
  <div class={webhooksStyles.page}>
    <div class={webhooksStyles.headerRow}>
      <div class="flex items-center gap-3">
        <Webhook class="size-5 text-primary" aria-hidden="true" />
        <div>
          <h1 class="text-xl font-semibold">Webhooks</h1>
          <p class="text-sm text-muted-foreground">
            Inbound GitHub and Linear webhook listeners and trigger deliveries for
            <span class="font-mono">{data.owner}</span>.
          </p>
        </div>
      </div>

      <Button
        size="sm"
        variant="outline"
        disabled={presenter.refreshing}
        data-testid="refresh-webhooks-button"
        onclick={() => void presenter.refresh()}
      >
        <RefreshCw
          class={`mr-1.5 size-3.5 ${presenter.refreshing ? 'animate-spin' : ''}`}
          aria-hidden="true"
        />
        {presenter.refreshing ? 'Refreshing...' : 'Refresh'}
      </Button>
    </div>

    <WebhookListenersCard
      integrations={presenter.webhooks}
      creating={presenter.creating}
      testingId={presenter.testingId}
      replayingId={presenter.replayingId}
      createdSecret={presenter.createdSecret}
      errorMsg={presenter.error}
      onCreate={(provider) => presenter.createWebhook(provider)}
      onTestPing={(integrationId) => presenter.sendTestPing(integrationId)}
      onReplay={(deliveryId) => presenter.replayDelivery(deliveryId)}
    />
  </div>
</AppShell>
