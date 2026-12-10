<script lang="ts">
  import { Badge, Button, Card } from '@cloudvoyant/helical-svelte'
  import { AppShell } from '$lib/components/index.js'
  import { FileCode2, Laptop, Save } from 'lucide-svelte'
  import { parseMiseTools, serializeMiseTools, validateMiseToolsToml } from 'utils/misex'
  import type { PageData } from './$types.js'

  let { data }: { data: PageData } = $props()

  let toolsBody = $state('')
  let saveMessage = $state<string | null>(null)
  let saveError = $state<string | null>(null)
  let saving = $state(false)

  $effect(() => {
    const parsed = data.workstation?.miseToml ? parseMiseTools(data.workstation.miseToml) : []
    toolsBody =
      parsed.length > 0
        ? serializeMiseTools(parsed)
            .replace(/^\[tools\]\r?\n?/, '')
            .trimEnd()
        : ''
  })

  const validation = $derived(validateMiseToolsToml(`[tools]\n${toolsBody}`))

  async function saveWorkstation() {
    saveMessage = null
    saveError = null
    if (!validation.valid) {
      saveError = validation.error
      return
    }
    saving = true
    try {
      const miseToml = serializeMiseTools(validation.tools)
      const res = await fetch(`/api/sandboxes/workstations/${encodeURIComponent(data.owner)}`, {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
        },
        body: JSON.stringify({ miseToml }),
      })
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: { message?: string } }
        throw new Error(err.error?.message || `Save failed (HTTP ${res.status})`)
      }
      saveMessage = 'Saved workstation tools.'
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
        <Laptop class="size-5 text-primary" aria-hidden="true" />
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
        <h2 class="text-base font-medium">Workstation Configuration</h2>
        <p class="text-xs text-muted-foreground">
          Declare additional tools to install in your organization&rsquo;s sandboxes. Platform
          runtime tools are managed automatically.
        </p>
      </div>

      <div class="overflow-hidden rounded-md border bg-muted/20 font-mono text-xs">
        <div class="flex items-center justify-between border-b bg-muted/50 px-3 py-2">
          <div class="flex items-center gap-2 text-foreground">
            <FileCode2 class="size-3.5 text-muted-foreground" aria-hidden="true" />
            <span class="font-medium">mise.toml</span>
          </div>
          <span class="text-[11px] text-muted-foreground">[tools] only</span>
        </div>

        <div class="border-b border-border/50 bg-muted/30 px-3 py-1.5 select-none">
          <span class="font-semibold text-sky-600 dark:text-sky-400">[tools]</span>
        </div>

        <textarea
          bind:value={toolsBody}
          rows="7"
          spellcheck="false"
          aria-label="mise.toml tools"
          placeholder={'node = "22"\nbun = "latest"'}
          class="block w-full resize-y border-0 bg-background px-3 py-2.5 font-mono text-xs leading-relaxed text-foreground placeholder:text-muted-foreground/50 focus:outline-none"
          data-testid="sandbox-mise-toml"></textarea>
      </div>

      <div class="flex items-center gap-3">
        <Button
          type="button"
          onclick={saveWorkstation}
          disabled={saving || data.mode !== 'cloud' || !validation.valid}
          data-testid="sandbox-save-config"
        >
          <Save class="mr-1.5 size-4" aria-hidden="true" />
          {saving ? 'Saving...' : 'Save workstation config'}
        </Button>
        {#if !validation.valid}
          <span class="text-xs text-destructive" data-testid="sandbox-validation-error">
            {validation.error}
          </span>
        {:else if saveMessage}
          <span class="text-xs text-emerald-600 dark:text-emerald-400">{saveMessage}</span>
        {:else if saveError}
          <span class="text-xs text-destructive">{saveError}</span>
        {/if}
      </div>
    </Card>
  </div>
</AppShell>
