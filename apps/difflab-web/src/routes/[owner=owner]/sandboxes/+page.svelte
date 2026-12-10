<script lang="ts">
  import { Badge, Button, Card } from '@cloudvoyant/helical-svelte'
  import { AppShell } from '$lib/components/index.js'
  import { FileCode2, Laptop, Plus, Save, X } from 'lucide-svelte'
  import { parseMiseTools, serializeMiseTools, validateMiseTools } from 'utils/misex'
  import type { PageData } from './$types.js'

  type ToolRow = {
    id: number
    name: string
    version: string
  }

  let { data }: { data: PageData } = $props()

  let nextId = 1
  let tools = $state<ToolRow[]>([])
  let saveMessage = $state<string | null>(null)
  let saveError = $state<string | null>(null)
  let saving = $state(false)

  $effect(() => {
    const parsed = data.workstation?.miseToml ? parseMiseTools(data.workstation.miseToml) : []
    tools =
      parsed.length > 0
        ? parsed.map((entry) => ({ id: nextId++, name: entry.name, version: entry.version }))
        : [{ id: nextId++, name: '', version: 'latest' }]
  })

  function addTool() {
    tools = [...tools, { id: nextId++, name: '', version: 'latest' }]
  }

  function removeTool(id: number) {
    const remaining = tools.filter((row) => row.id !== id)
    tools = remaining.length > 0 ? remaining : [{ id: nextId++, name: '', version: 'latest' }]
  }

  const validation = $derived(validateMiseTools(tools))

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
          'x-difflab-api-version': '1',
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

      <div
        class="overflow-hidden rounded-md border bg-muted/20 font-mono text-xs"
        data-testid="sandbox-mise-toml"
      >
        <div class="flex items-center justify-between border-b bg-muted/50 px-3 py-2">
          <div class="flex items-center gap-2 text-foreground">
            <FileCode2 class="size-3.5 text-muted-foreground" aria-hidden="true" />
            <span class="font-medium">mise.toml</span>
          </div>
          <span class="text-[11px] text-muted-foreground">[tools] only</span>
        </div>

        <div class="divide-y divide-border/40 py-2">
          <div class="flex items-center px-3 py-1">
            <span class="w-7 select-none text-right pr-3 text-muted-foreground/60">1</span>
            <span class="font-semibold text-sky-600 dark:text-sky-400">[tools]</span>
          </div>

          {#each tools as row, index (row.id)}
            <div class="group flex items-center gap-1.5 px-3 py-1 hover:bg-muted/30">
              <span class="w-7 select-none text-right pr-3 text-muted-foreground/60">
                {index + 2}
              </span>
              <input
                type="text"
                bind:value={row.name}
                placeholder="node"
                aria-label={`Tool ${index + 1} name`}
                class="w-44 rounded border border-transparent bg-background/80 px-2 py-1 font-mono text-xs text-foreground placeholder:text-muted-foreground/50 focus:border-input focus:outline-none"
                data-testid={`sandbox-tool-name-${index}`}
              />
              <span class="select-none text-muted-foreground">=</span>
              <div class="flex items-center">
                <span class="select-none text-emerald-600 dark:text-emerald-400">"</span>
                <input
                  type="text"
                  bind:value={row.version}
                  placeholder="latest"
                  aria-label={`Tool ${index + 1} version`}
                  class="w-32 rounded border border-transparent bg-background/80 px-2 py-1 font-mono text-xs text-emerald-700 placeholder:text-muted-foreground/50 focus:border-input focus:outline-none dark:text-emerald-300"
                  data-testid={`sandbox-tool-version-${index}`}
                />
                <span class="select-none text-emerald-600 dark:text-emerald-400">"</span>
              </div>
              <button
                type="button"
                onclick={() => removeTool(row.id)}
                aria-label={`Remove tool ${row.name || index + 1}`}
                class="ml-auto rounded p-1 text-muted-foreground opacity-60 transition hover:bg-muted hover:text-destructive hover:opacity-100"
              >
                <X class="size-3.5" aria-hidden="true" />
              </button>
            </div>
          {/each}

          <div class="flex items-center px-3 pt-2 pb-1">
            <span class="w-7 select-none text-right pr-3 text-muted-foreground/60">
              {tools.length + 2}
            </span>
            <button
              type="button"
              onclick={addTool}
              class="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-muted-foreground transition hover:bg-muted hover:text-foreground"
              data-testid="sandbox-add-tool"
            >
              <Plus class="size-3.5" aria-hidden="true" />
              Add tool
            </button>
          </div>
        </div>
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
