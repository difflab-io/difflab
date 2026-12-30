<script lang="ts">
  import { Badge, Button, Card } from '@cloudvoyant/helical-svelte'
  import { Bot, Cloud, RotateCw, Server, Terminal } from 'lucide-svelte'
  import { sandboxesStyles } from './styles.js'
  import type {
    ActiveMachineViewModel,
    MachineStatusTone,
    UnassignedJobViewModel,
  } from './view-models/index.js'

  type Props = {
    owner: string
    sandboxes: ActiveMachineViewModel[]
    unassignedJobs: UnassignedJobViewModel[]
    retryingJobId?: string | null
    onRetryJob: (jobId: string, assignedTarget?: 'local' | 'remote') => Promise<void>
  }

  let { owner, sandboxes, unassignedJobs, retryingJobId = null, onRetryJob }: Props = $props()

  function toneClass(tone: MachineStatusTone): string {
    if (tone === 'online') return sandboxesStyles.statusOnline
    if (tone === 'warn') return sandboxesStyles.statusWarn
    return sandboxesStyles.statusMuted
  }
</script>

<Card class={sandboxesStyles.card} data-testid="active-sandboxes-card">
  <div class="flex items-center justify-between gap-2">
    <div class="flex items-center gap-2">
      <Server class="size-4 text-primary" aria-hidden="true" />
      <div>
        <h2 class="text-base font-medium">Remote Sandboxes</h2>
        <p class="text-xs text-muted-foreground">
          Online cloud sandboxes and the fallback or remote flows running on each host.
        </p>
      </div>
    </div>
    <Badge variant="outline">{sandboxes.length} active</Badge>
  </div>

  {#if sandboxes.length === 0}
    <p class="text-sm text-muted-foreground">
      No remote sandboxes are active right now. Dispatch a remote flow or attach via CLI to wake one
      on demand:
    </p>
    <pre
      class={sandboxesStyles.codeBox}>difflab flow go autoreview --dispatch --target remote --org {owner} --workspace DIFFLAB</pre>
  {:else}
    <div class="flex flex-col gap-3">
      {#each sandboxes as machine (machine.id)}
        <div class={sandboxesStyles.machineItem} data-testid={`sandbox-row-${machine.id}`}>
          <div class={sandboxesStyles.machineHeader}>
            <div class="flex flex-wrap items-center gap-2">
              <span class="font-mono text-sm font-medium">{machine.displayName}</span>
              {#key machine.status}
                <Badge variant="outline" class={toneClass(machine.statusTone)}
                  >{machine.status}</Badge
                >
              {/key}
              <Badge variant="outline" class="font-mono">{machine.capacityLabel}</Badge>
              <Badge variant="outline" class="font-mono">{machine.environment}</Badge>
              {#if machine.runtimeKind}
                <Badge variant="outline" class="font-mono">{machine.runtimeKind}</Badge>
              {:else if machine.providerKind}
                <Badge variant="outline" class="font-mono">{machine.providerKind}</Badge>
              {/if}
              {#if machine.muxBackend}
                <Badge variant="outline" class="font-mono">{machine.muxBackend}</Badge>
              {/if}
            </div>
            <span class="font-mono text-xs text-muted-foreground">
              difflab sandbox attach --org {owner}
            </span>
          </div>

          <div class={sandboxesStyles.flowList}>
            {#if machine.runningFlows.length === 0}
              <span class="text-xs text-muted-foreground"
                >No flows currently running on this sandbox.</span
              >
            {:else}
              {#each machine.runningFlows as flow (flow.id)}
                <div class={sandboxesStyles.flowRow} data-testid={`running-flow-${flow.id}`}>
                  <div class="flex flex-wrap items-center gap-2">
                    <Terminal class="size-3.5 text-muted-foreground" aria-hidden="true" />
                    <span class="font-mono font-semibold">{flow.flowName}</span>
                    <Badge variant="outline" class={sandboxesStyles.statusBusy}>{flow.status}</Badge
                    >
                    <Badge
                      variant="outline"
                      class="font-mono"
                      data-testid={`flow-executor-${flow.id}`}
                    >
                      <Bot class="mr-1 size-3" aria-hidden="true" />
                      {flow.executorLabel}
                    </Badge>
                    {#if flow.externalAuthorRef}
                      <span class="font-mono text-muted-foreground">{flow.externalAuthorRef}</span>
                    {/if}
                    <span class="font-mono text-muted-foreground">{flow.workspaceKey}</span>
                    {#if flow.repoSlug}
                      <span class="font-mono text-muted-foreground">{flow.repoSlug}</span>
                    {/if}
                  </div>
                  <div
                    class="flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted-foreground"
                  >
                    {#if flow.muxWindow}
                      <span>window: {flow.muxWindow}</span>
                    {/if}
                    {#if flow.conversationId}
                      <span>conv: {flow.conversationId}</span>
                    {/if}
                  </div>
                </div>
              {/each}
            {/if}
          </div>
        </div>
      {/each}
    </div>
  {/if}
</Card>

{#if unassignedJobs.length > 0}
  <Card class={sandboxesStyles.card} data-testid="unassigned-jobs-card">
    <div class="flex items-center justify-between gap-2">
      <div>
        <h2 class="text-base font-medium">Queued &amp; Interrupted Flows</h2>
        <p class="text-xs text-muted-foreground">
          Flows waiting for an available runner or interrupted after a workstation lease expired.
        </p>
      </div>
      <Badge variant="outline">{unassignedJobs.length}</Badge>
    </div>

    <div class="flex flex-col gap-2">
      {#each unassignedJobs as job (job.id)}
        <div class={sandboxesStyles.flowRow} data-testid={`unassigned-job-${job.id}`}>
          <div class="flex flex-wrap items-center gap-2">
            <span class="font-mono font-semibold">{job.flowName}</span>
            <Badge variant="outline" class={toneClass(job.statusTone)}>{job.status}</Badge>
            <Badge variant="outline" class="font-mono">
              <Bot class="mr-1 size-3" aria-hidden="true" />
              {job.executorLabel}
            </Badge>
            {#if job.externalAuthorRef}
              <span class="font-mono text-muted-foreground">{job.externalAuthorRef}</span>
            {/if}
            <span class="font-mono text-muted-foreground">{job.workspaceKey}</span>
            <span class="font-mono text-muted-foreground">target: {job.assignedTarget}</span>
            {#if job.errorMessage}
              <span class="text-destructive">{job.errorMessage}</span>
            {/if}
          </div>
          {#if job.canRetry}
            <div class="flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={retryingJobId === job.id}
                onclick={() => void onRetryJob(job.id)}
              >
                <RotateCw class="mr-1 size-3" aria-hidden="true" />
                Retry
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={retryingJobId === job.id}
                onclick={() => void onRetryJob(job.id, 'remote')}
              >
                <Cloud class="mr-1 size-3" aria-hidden="true" />
                Run on remote
              </Button>
            </div>
          {/if}
        </div>
      {/each}
    </div>
  </Card>
{/if}
