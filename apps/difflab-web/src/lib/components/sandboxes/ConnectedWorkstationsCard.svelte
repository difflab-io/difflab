<script lang="ts">
  import { Badge, Button, Card } from '@cloudvoyant/helical-svelte'
  import { Bot, Laptop, Terminal, X } from 'lucide-svelte'
  import { sandboxesStyles } from './styles.js'
  import type { ActiveMachineViewModel, MachineStatusTone } from './view-models/index.js'

  type Props = {
    owner: string
    workstations: ActiveMachineViewModel[]
    dismissingRunnerId?: string | null
    onDismissRunner?: (runnerId: string) => Promise<void>
  }

  let { owner, workstations, dismissingRunnerId = null, onDismissRunner }: Props = $props()

  function toneClass(tone: MachineStatusTone): string {
    if (tone === 'online') return sandboxesStyles.statusOnline
    if (tone === 'warn') return sandboxesStyles.statusWarn
    return sandboxesStyles.statusMuted
  }
</script>

<Card class={sandboxesStyles.card} data-testid="connected-workstations-card">
  <div class="flex items-center justify-between gap-2">
    <div class="flex items-center gap-2">
      <Laptop class="size-4 text-primary" aria-hidden="true" />
      <div>
        <h2 class="text-base font-medium">Developer Machines</h2>
        <p class="text-xs text-muted-foreground">
          Connected local workstations running <span class="font-mono">difflab sandbox up</span> and the
          flows currently running on each machine.
        </p>
      </div>
    </div>
    <Badge variant="outline">{workstations.length} registered</Badge>
  </div>

  {#if workstations.length === 0}
    <p class="text-sm text-muted-foreground">
      No developer machines have connected yet. Start your local runner daemon to claim queued flows
      locally first:
    </p>
    <pre class={sandboxesStyles.codeBox}>difflab sandbox up --org {owner}</pre>
  {:else}
    <div class="flex flex-col gap-3">
      {#each workstations as machine (machine.id)}
        <div class={sandboxesStyles.machineItem} data-testid={`workstation-row-${machine.id}`}>
          <div class={sandboxesStyles.machineHeader}>
            <div class="flex flex-wrap items-center gap-2">
              <span class="font-medium text-sm">{machine.displayName}</span>
              {#key machine.status}
                <Badge variant="outline" class={toneClass(machine.statusTone)}
                  >{machine.status}</Badge
                >
              {/key}
              <Badge variant="outline" class="font-mono">{machine.capacityLabel}</Badge>
              <Badge variant="outline" class="font-mono">{machine.environment}</Badge>
              {#if machine.runtimeKind}
                <Badge variant="outline" class="font-mono">{machine.runtimeKind}</Badge>
              {/if}
              {#if machine.muxBackend}
                <Badge variant="outline" class="font-mono">{machine.muxBackend}</Badge>
              {/if}
              {#if machine.defaultHarness}
                <Badge variant="outline" class="font-mono">{machine.defaultHarness}</Badge>
              {/if}
            </div>
            <div class="flex items-center gap-2">
              {#if machine.ownerLabel}
                <span class="font-mono text-xs text-muted-foreground"
                  >owner: {machine.ownerLabel}</span
                >
              {/if}
              {#if onDismissRunner && machine.canDismiss && machine.runnerId}
                <Button
                  size="sm"
                  variant="text"
                  disabled={dismissingRunnerId === machine.runnerId}
                  data-testid={`dismiss-runner-${machine.runnerId}`}
                  onclick={() => void onDismissRunner(machine.runnerId!)}
                >
                  <X class="mr-1 size-3" aria-hidden="true" />
                  Dismiss
                </Button>
              {/if}
            </div>
          </div>

          <div class={sandboxesStyles.flowList}>
            {#if machine.runningFlows.length === 0}
              <span class="text-xs text-muted-foreground"
                >No flows currently running on this machine.</span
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
                    {#if flow.harnessKind}
                      <Badge variant="outline" class="font-mono">{flow.harnessKind}</Badge>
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
                    <span>{flow.attachCommand}</span>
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
