<script lang="ts">
  import { Button } from '@cloudvoyant/helical-svelte'
  import {
    ActiveSandboxesCard,
    AppShell,
    ConnectedWorkstationsCard,
    SandboxesPresenter,
    SandboxesTopbarControls,
    WebhookListenersCard,
    WorkstationConfigCard,
    sandboxesStyles,
  } from '$lib/components/index.js'
  import { Laptop, RefreshCw } from 'lucide-svelte'
  import type { PageData } from './$types.js'

  let { data }: { data: PageData } = $props()

  const basePath = $derived(`/${encodeURIComponent(data.owner)}/sandboxes`)

  const presenter = new SandboxesPresenter({
    owner: '',
    overview: null,
    webhookIntegrations: [],
  })

  $effect(() => {
    presenter.hydrate({
      owner: data.owner,
      overview: data.overview,
      webhookIntegrations: data.webhookIntegrations,
    })
  })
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
          disabled={presenter.refreshing}
          data-testid="refresh-sandboxes-button"
          onclick={() => void presenter.refresh()}
        >
          <RefreshCw
            class={`mr-1.5 size-3.5 ${presenter.refreshing ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          {presenter.refreshing ? 'Refreshing...' : 'Refresh'}
        </Button>
      {/if}
    </div>

    {#if presenter.refreshError}
      <p class="text-xs text-destructive">{presenter.refreshError}</p>
    {/if}

    {#if data.tab === 'active'}
      <ConnectedWorkstationsCard
        owner={data.owner}
        workstations={presenter.workstations}
        dismissingRunnerId={presenter.dismissingRunnerId}
        onDismissRunner={(runnerId) => presenter.dismissRunner(runnerId)}
      />
      <ActiveSandboxesCard
        owner={data.owner}
        sandboxes={presenter.sandboxes}
        unassignedJobs={presenter.unassignedJobs}
        retryingJobId={presenter.retryingJobId}
        onRetryJob={(jobId, target) => presenter.retryJob(jobId, target)}
      />
    {:else}
      <WorkstationConfigCard
        owner={data.owner}
        initialForm={presenter.policyFormDefaults}
        saving={presenter.savingPolicy}
        saveMessage={presenter.policyMessage}
        saveError={presenter.policyError}
        onSave={(form) => presenter.savePolicy(form)}
      />
      <WebhookListenersCard
        integrations={presenter.webhooks}
        creating={presenter.creatingWebhook}
        testingId={presenter.testingWebhookId}
        createdSecret={presenter.createdWebhookSecret}
        errorMsg={presenter.webhookError}
        onCreate={(provider) => presenter.createWebhook(provider)}
        onTestPing={(integrationId) => presenter.sendWebhookTestPing(integrationId)}
      />
    {/if}
  </div>
</AppShell>
