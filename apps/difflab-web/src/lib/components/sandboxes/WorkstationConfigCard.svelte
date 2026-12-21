<script lang="ts">
  import { Badge, Button, Card } from '@cloudvoyant/helical-svelte'
  import { FileCode2, Save } from 'lucide-svelte'
  import { sandboxesStyles } from './styles.js'
  import { sandboxPolicyViewModel, type SandboxPolicyFormState } from './view-models/index.js'

  type Props = {
    owner: string
    initialForm: SandboxPolicyFormState
    saving: boolean
    saveMessage: string | null
    saveError: string | null
    onSave: (form: SandboxPolicyFormState) => Promise<void>
  }

  let { owner, initialForm, saving, saveMessage, saveError, onSave }: Props = $props()

  let toolsBody = $state('')
  let defaultRemoteHarness = $state('auto')
  let localInterruptionPolicy = $state<'mark-interrupted' | 'failover-remote'>('mark-interrupted')
  let presenceLeaseSeconds = $state(60)
  let localJobLeaseMinutes = $state(5)
  let remoteJobLeaseMinutes = $state(2)

  $effect(() => {
    toolsBody = initialForm.toolsBody
    defaultRemoteHarness = initialForm.defaultRemoteHarness
    localInterruptionPolicy = initialForm.localInterruptionPolicy
    presenceLeaseSeconds = initialForm.presenceLeaseSeconds
    localJobLeaseMinutes = initialForm.localJobLeaseMinutes
    remoteJobLeaseMinutes = initialForm.remoteJobLeaseMinutes
  })

  const validation = $derived(sandboxPolicyViewModel.validateTools(toolsBody))

  function handleSave() {
    void onSave({
      toolsBody,
      defaultRemoteHarness,
      localInterruptionPolicy,
      presenceLeaseSeconds,
      localJobLeaseMinutes,
      remoteJobLeaseMinutes,
    })
  }
</script>

<Card class={sandboxesStyles.card} data-testid="workstation-config-card">
  <div>
    <h2 class="text-base font-medium">Organization Sandbox Configuration</h2>
    <p class="text-xs text-muted-foreground">
      Configure shared <span class="font-mono">mise.toml</span> tools, remote coding harness
      defaults, and runner lease and interruption policy for <span class="font-mono">{owner}</span>.
    </p>
  </div>

  <div class="grid gap-4 sm:grid-cols-2">
    <label class="flex flex-col gap-1.5 text-xs">
      <span class="font-medium">Default remote coding harness</span>
      <select
        class={sandboxesStyles.select}
        data-testid="remote-harness-select"
        bind:value={defaultRemoteHarness}
      >
        <option value="auto">auto</option>
        <option value="agy">agy</option>
        <option value="claude">claude</option>
        <option value="codex">codex</option>
        <option value="opencode">opencode</option>
        <option value="pi">pi</option>
        <option value="cursor">cursor</option>
      </select>
    </label>

    <label class="flex flex-col gap-1.5 text-xs">
      <span class="font-medium">Local job interruption policy</span>
      <select
        class={sandboxesStyles.select}
        data-testid="local-interruption-policy-select"
        bind:value={localInterruptionPolicy}
      >
        <option value="mark-interrupted">mark-interrupted (manual retry / run on remote)</option>
        <option value="failover-remote">failover-remote (auto re-run on remote sandbox)</option>
      </select>
    </label>

    <label class="flex flex-col gap-1.5 text-xs">
      <span class="font-medium">Presence lease (seconds)</span>
      <input
        type="number"
        min="5"
        class={sandboxesStyles.input}
        data-testid="presence-lease-input"
        bind:value={presenceLeaseSeconds}
      />
    </label>

    <div class="grid grid-cols-2 gap-3">
      <label class="flex flex-col gap-1.5 text-xs">
        <span class="font-medium">Local job lease (min)</span>
        <input
          type="number"
          min="1"
          class={sandboxesStyles.input}
          data-testid="local-job-lease-input"
          bind:value={localJobLeaseMinutes}
        />
      </label>
      <label class="flex flex-col gap-1.5 text-xs">
        <span class="font-medium">Remote job lease (min)</span>
        <input
          type="number"
          min="1"
          class={sandboxesStyles.input}
          data-testid="remote-job-lease-input"
          bind:value={remoteJobLeaseMinutes}
        />
      </label>
    </div>
  </div>

  <div class="flex flex-col gap-2">
    <div class="flex items-center justify-between">
      <label class="flex items-center gap-2 text-xs font-medium" for="mise-tools-editor">
        <FileCode2 class="size-3.5 text-muted-foreground" aria-hidden="true" />
        <span class="font-mono">[tools]</span> (mise.toml)
      </label>
      {#if validation.valid}
        <Badge variant="outline">
          {validation.tools.length} tool{validation.tools.length === 1 ? '' : 's'}
        </Badge>
      {:else}
        <Badge variant="solid" class="bg-destructive text-destructive-foreground"
          >Invalid TOML</Badge
        >
      {/if}
    </div>
    <textarea
      id="mise-tools-editor"
      data-testid="sandbox-mise-toml"
      bind:value={toolsBody}
      placeholder={'node = "22"\npython = "3.12"\n"npm:@anthropic-ai/claude-code" = "latest"'}
      class={sandboxesStyles.textarea}
      spellcheck="false"></textarea>
    {#if !validation.valid}
      <p class="text-xs text-destructive" data-testid="sandbox-validation-error">
        {validation.error}
      </p>
    {/if}
  </div>

  <div class="flex items-center justify-between gap-3">
    <div class="text-xs">
      {#if saveError}
        <span class="text-destructive">{saveError}</span>
      {:else if saveMessage}
        <span class="text-emerald-600 dark:text-emerald-400">{saveMessage}</span>
      {/if}
    </div>
    <Button
      size="sm"
      disabled={saving || !validation.valid}
      data-testid="sandbox-save-config"
      onclick={handleSave}
    >
      <Save class="mr-1.5 size-3.5" aria-hidden="true" />
      {saving ? 'Saving...' : 'Save configuration'}
    </Button>
  </div>
</Card>
