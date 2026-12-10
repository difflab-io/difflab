<script lang="ts">
  import { Badge, Button, Card } from '@cloudvoyant/helical-svelte'
  import { AppShell } from '$lib/components/index.js'
  import { Save, Terminal } from 'lucide-svelte'
  import type { PageData } from './$types.js'

  let { data }: { data: PageData } = $props()

  const DEFAULT_MISE =
    '# Org workstation tools (mandatory base tools are layered automatically)\n[tools]\nagy = "latest"\n'
  const DEFAULT_FNOX =
    '# Secret references only (never store plaintext secrets here)\n[secrets]\nOPENROUTER_API_KEY = { provider = "gcp-sm" }\n'

  let miseToml = $state(DEFAULT_MISE)
  let fnoxToml = $state(DEFAULT_FNOX)
  let saveMessage = $state<string | null>(null)
  let saveError = $state<string | null>(null)
  let saving = $state(false)

  $effect(() => {
    miseToml = data.workstation?.miseToml ?? DEFAULT_MISE
    fnoxToml = data.workstation?.fnoxToml ?? DEFAULT_FNOX
  })

  async function saveWorkstation() {
    saving = true
    saveMessage = null
    saveError = null
    try {
      const res = await fetch(`/api/sandboxes/workstations/${encodeURIComponent(data.owner)}`, {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
          'x-difflab-api-version': '1',
        },
        body: JSON.stringify({
          miseToml,
          fnoxToml: fnoxToml.trim() ? fnoxToml : null,
        }),
      })
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: { message?: string } }
        throw new Error(err.error?.message || `Save failed (HTTP ${res.status})`)
      }
      saveMessage = 'Saved workstation configuration.'
    } catch (error) {
      saveError = error instanceof Error ? error.message : String(error)
    } finally {
      saving = false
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
  <div class="mx-auto flex w-full max-w-4xl flex-col gap-6 p-6">
    <div class="flex items-center justify-between">
      <div class="flex items-center gap-3">
        <Terminal class="size-5 text-primary" aria-hidden="true" />
        <div>
          <h1 class="text-xl font-semibold">Sandboxes</h1>
          <p class="text-sm text-muted-foreground">
            Configure the persistent workstation for
            <span class="font-mono">{data.owner}</span>.
          </p>
        </div>
      </div>
      <Badge variant="outline">
        {data.sandbox ? `Sandbox: ${data.sandbox.status}` : 'Sandbox: not provisioned'}
      </Badge>
    </div>

    <Card class="flex flex-col gap-3 p-5">
      <h2 class="text-base font-medium">Organization Sandbox (v1: single persistent VM)</h2>
      {#if data.sandbox}
        <div class="grid gap-2 text-sm sm:grid-cols-2">
          <div>
            <span class="text-muted-foreground">Instance:</span>
            <span class="ml-1 font-mono">{data.sandbox.instanceName}</span>
          </div>
          <div>
            <span class="text-muted-foreground">Provider:</span>
            <span class="ml-1 font-mono">{data.sandbox.providerKind}</span>
          </div>
          <div>
            <span class="text-muted-foreground">SSH target:</span>
            <span class="ml-1 font-mono">
              {data.sandbox.sshUser}@{data.sandbox.sshHost ?? 'pending'}:{data.sandbox.sshPort}
            </span>
          </div>
        </div>
      {:else}
        <p class="text-sm text-muted-foreground">
          No remote sandbox is active yet. Run a remote flow or attach via CLI to provision one on
          demand:
        </p>
      {/if}
      <pre
        class="overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-xs">difflab flow go tic-tac-toe --remote --org {data.owner} --workspace DIFFLAB --mux herdr
difflab sandbox attach --org {data.owner} --workspace DIFFLAB</pre>
    </Card>

    <Card class="flex flex-col gap-4 p-5">
      <div>
        <h2 class="text-base font-medium">Workstation Configuration (`mise.toml` + `fnox.toml`)</h2>
        <p class="text-xs text-muted-foreground">
          Mandatory platform tools (`difflab`, `diffbook`, `diffwiki`, `fnox`, `zinit`, `starship`,
          `herdrcore`, `tmux`) are layered opaquely at bootstrap. Never put plaintext secrets in
          `mise.toml`.
        </p>
      </div>

      <label class="flex flex-col gap-1.5 text-sm">
        <span class="font-medium font-mono text-xs">mise.toml</span>
        <textarea
          bind:value={miseToml}
          rows="7"
          class="w-full rounded-md border bg-background p-3 font-mono text-xs"
          data-testid="sandbox-mise-toml"></textarea>
      </label>

      <label class="flex flex-col gap-1.5 text-sm">
        <span class="font-medium font-mono text-xs">fnox.toml (optional secret references)</span>
        <textarea
          bind:value={fnoxToml}
          rows="4"
          class="w-full rounded-md border bg-background p-3 font-mono text-xs"
          data-testid="sandbox-fnox-toml"></textarea>
      </label>

      <div class="flex items-center gap-3">
        <Button
          type="button"
          onclick={saveWorkstation}
          disabled={saving || data.mode !== 'cloud'}
          data-testid="sandbox-save-config"
        >
          <Save class="mr-1.5 size-4" aria-hidden="true" />
          {saving ? 'Saving...' : 'Save workstation config'}
        </Button>
        {#if saveMessage}
          <span class="text-xs text-emerald-600 dark:text-emerald-400">{saveMessage}</span>
        {/if}
        {#if saveError}
          <span class="text-xs text-destructive">{saveError}</span>
        {/if}
      </div>
    </Card>
  </div>
</AppShell>
