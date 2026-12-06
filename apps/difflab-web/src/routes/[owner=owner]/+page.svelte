<script lang="ts">
  import { invalidateAll } from '$app/navigation'
  import {
    Badge,
    Button,
    Card,
    CardBody,
    CardDescription,
    CardHeader,
    CardTitle,
    Dialog,
    DialogBackdrop,
    DialogContent,
    DialogDismiss,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Field,
    FieldLabel,
    HStack,
    Input,
    Notice,
    VStack,
  } from '@cloudvoyant/helical-svelte'
  import {
    AppShell,
    WorkspaceAppearanceDialog,
    WorkspaceIcon,
    type ShellWorkspaceOption,
  } from '@difflab/ui'
  import type { PageData } from './$types.js'

  let { data }: { data: PageData } = $props()

  const ownerPath = $derived(`/${encodeURIComponent(data.owner)}`)
  const canManageWorkspaces = $derived(data.mode === 'local' || data.userId !== null)

  let editingWorkspace = $state<ShellWorkspaceOption | null>(null)
  let createDialogOpen = $state(false)
  let newWorkspaceKey = $state('')
  let newWorkspaceName = $state('')
  let newWorkspaceVisibility = $state<'private' | 'public'>('private')
  let creatingWorkspace = $state(false)
  let createWorkspaceError = $state<string | null>(null)

  function orgHeaders(): Record<string, string> {
    return data.mode === 'cloud'
      ? { 'content-type': 'application/json', 'x-difflab-org': data.owner }
      : { 'content-type': 'application/json' }
  }

  function openCreateDialog() {
    newWorkspaceKey = ''
    newWorkspaceName = ''
    newWorkspaceVisibility = 'private'
    createWorkspaceError = null
    creatingWorkspace = false
    createDialogOpen = true
  }

  async function handleCreateWorkspace(event: SubmitEvent) {
    event.preventDefault()
    const key = newWorkspaceKey.trim().toUpperCase()
    const name = newWorkspaceName.trim()
    if (!key || !name) {
      createWorkspaceError = 'Workspace key and name are required'
      return
    }
    creatingWorkspace = true
    createWorkspaceError = null
    try {
      const response = await fetch('/api/workspaces', {
        method: 'POST',
        headers: orgHeaders(),
        body: JSON.stringify({
          key,
          name,
          visibility: newWorkspaceVisibility,
          repositoryUrls: [],
        }),
      })
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as {
          error?: string
          message?: string
        } | null
        throw new Error(
          payload?.message || payload?.error || `Failed to create workspace (${response.status})`,
        )
      }
      createDialogOpen = false
      await invalidateAll()
    } catch (err) {
      createWorkspaceError = err instanceof Error ? err.message : 'Failed to create workspace'
    } finally {
      creatingWorkspace = false
    }
  }

  async function handleSaveWorkspaceAppearance(patch: {
    name: string
    icon: string | null
    color: string | null
  }) {
    if (!editingWorkspace) return
    const response = await fetch(`/api/workspaces/${encodeURIComponent(editingWorkspace.key)}`, {
      method: 'PATCH',
      headers: orgHeaders(),
      body: JSON.stringify(patch),
    })
    if (!response.ok) {
      const payload = (await response.json().catch(() => null)) as { error?: string } | null
      throw new Error(payload?.error || `Failed to save workspace (${response.status})`)
    }
    await invalidateAll()
  }
</script>

<AppShell
  mode={data.mode}
  owner={data.owner}
  activeSection="home"
  accounts={data.accounts}
  workspaces={data.workspaces}
  userLabel={data.userLabel}
>
  <VStack class="gap-6">
    <Card>
      <CardHeader>
        <HStack class="items-center justify-between gap-2">
          <div>
            <CardTitle>Workspaces</CardTitle>
            <CardDescription>
              Select a workspace under {data.ownerName} ({data.owner}) to narrow Plans, Reviews, and
              Flows, or browse org-wide from the sidebar.
            </CardDescription>
          </div>
          {#if canManageWorkspaces}
            <Button type="button" variant="outline" size="sm" onclick={openCreateDialog}>
              New workspace
            </Button>
          {/if}
        </HStack>
      </CardHeader>
      <CardBody>
        {#if data.workspaces.length === 0}
          <p class="text-sm text-muted-foreground">
            No workspaces yet. Run <code class="font-mono">difflab init MYPROJ</code>
            {#if data.mode === 'cloud'}
              or <code class="font-mono">difflab sync</code>
            {/if}
            to add one.
          </p>
        {:else}
          <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
            {#each data.workspaces as ws (ws.key)}
              <div
                class="flex items-center justify-between gap-2 rounded-md border border-border p-3 transition-colors hover:bg-muted/50"
              >
                <a
                  href={`${ownerPath}/${encodeURIComponent(ws.key)}`}
                  class="flex min-w-0 flex-1 items-center gap-2.5"
                >
                  <WorkspaceIcon icon={ws.icon} color={ws.color} size={16} />
                  <div class="min-w-0">
                    <div class="truncate text-sm font-medium text-foreground">{ws.name}</div>
                    <div class="font-mono text-xs text-muted-foreground">{ws.key}</div>
                  </div>
                </a>
                <div class="flex shrink-0 items-center gap-1.5">
                  {#if data.mode === 'cloud'}
                    <Badge variant="outline">{ws.visibility}</Badge>
                  {/if}
                  <button
                    type="button"
                    class="inline-flex size-7 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                    aria-label={`Customize ${ws.name}`}
                    title="Customize workspace icon & color"
                    onclick={() => (editingWorkspace = ws)}
                  >
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.75"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      class="size-3.5"
                      aria-hidden="true"
                    >
                      <path
                        d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"
                      />
                    </svg>
                  </button>
                </div>
              </div>
            {/each}
          </div>
        {/if}
      </CardBody>
    </Card>

    <div class="grid grid-cols-1 gap-4 md:grid-cols-3">
      <Card>
        <CardHeader>
          <HStack class="items-center justify-between">
            <CardTitle class="text-sm">Latest Plan</CardTitle>
            <Badge variant="outline">Plans</Badge>
          </HStack>
        </CardHeader>
        <CardBody>
          {#if data.recentPlan}
            <a href={`${ownerPath}/plans`} class="text-sm font-medium underline">
              {data.recentPlan.title}
            </a>
            <p class="mt-1 text-xs text-muted-foreground">
              {data.recentPlan.workspaceKey} · {data.recentPlan.repoSlug} · {data.recentPlan
                .status ?? 'draft'}
            </p>
          {:else}
            <p class="text-xs text-muted-foreground">No plans yet.</p>
          {/if}
        </CardBody>
      </Card>

      <Card>
        <CardHeader>
          <HStack class="items-center justify-between">
            <CardTitle class="text-sm">Latest Flow</CardTitle>
            <Badge variant="outline">Flows</Badge>
          </HStack>
        </CardHeader>
        <CardBody>
          {#if data.recentFlow}
            <a href={`${ownerPath}/flows`} class="text-sm font-medium underline">
              {data.recentFlow.title}
            </a>
            <p class="mt-1 text-xs text-muted-foreground">
              {data.recentFlow.workspaceKey} · {data.recentFlow.repoSlug} · {data.recentFlow
                .status ?? 'running'}
            </p>
          {:else}
            <p class="text-xs text-muted-foreground">No flow runs yet.</p>
          {/if}
        </CardBody>
      </Card>

      <Card>
        <CardHeader>
          <HStack class="items-center justify-between">
            <CardTitle class="text-sm">Latest Review</CardTitle>
            <Badge variant="outline">Reviews</Badge>
          </HStack>
        </CardHeader>
        <CardBody>
          {#if data.recentReview}
            <a href={`${ownerPath}/reviews`} class="text-sm font-medium underline">
              {data.recentReview.title}
            </a>
            <p class="mt-1 text-xs text-muted-foreground">
              {data.recentReview.workspaceKey} · {data.recentReview.repoSlug} · {data.recentReview
                .status ?? 'open'}
            </p>
          {:else}
            <p class="text-xs text-muted-foreground">No reviews yet.</p>
          {/if}
        </CardBody>
      </Card>
    </div>
  </VStack>

  {#if editingWorkspace}
    <WorkspaceAppearanceDialog
      open={true}
      workspaceKey={editingWorkspace.key}
      initialName={editingWorkspace.name}
      initialIcon={editingWorkspace.icon ?? null}
      initialColor={editingWorkspace.color ?? null}
      onClose={() => (editingWorkspace = null)}
      onSave={handleSaveWorkspaceAppearance}
    />
  {/if}

  {#if createDialogOpen}
    <Dialog
      open={true}
      onOpenChange={({ open }) => {
        if (!open) createDialogOpen = false
      }}
    >
      <DialogBackdrop />
      <DialogContent class="max-w-md">
        <DialogHeader>
          <DialogTitle>New Workspace</DialogTitle>
        </DialogHeader>
        <form class="flex flex-col gap-3" onsubmit={handleCreateWorkspace}>
          <Field>
            <FieldLabel>Key</FieldLabel>
            <Input
              size="sm"
              type="text"
              aria-label="Workspace key"
              placeholder="DIFFLAB"
              value={newWorkspaceKey}
              oninput={(event) => {
                newWorkspaceKey = event.currentTarget.value.toUpperCase()
                createWorkspaceError = null
              }}
            />
          </Field>
          <Field>
            <FieldLabel>Name</FieldLabel>
            <Input
              size="sm"
              type="text"
              aria-label="Workspace name"
              placeholder="Difflab"
              value={newWorkspaceName}
              oninput={(event) => {
                newWorkspaceName = event.currentTarget.value
                createWorkspaceError = null
              }}
            />
          </Field>
          {#if data.mode === 'cloud'}
            <Field>
              <FieldLabel>Visibility</FieldLabel>
              <HStack class="gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={newWorkspaceVisibility === 'private' ? 'solid' : 'outline'}
                  onclick={() => (newWorkspaceVisibility = 'private')}
                >
                  Private
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={newWorkspaceVisibility === 'public' ? 'solid' : 'outline'}
                  onclick={() => (newWorkspaceVisibility = 'public')}
                >
                  Public
                </Button>
              </HStack>
            </Field>
          {/if}
          {#if createWorkspaceError}
            <Notice variant="error" class="text-xs">{createWorkspaceError}</Notice>
          {/if}
          <DialogFooter>
            <Button
              type="button"
              variant="text"
              size="sm"
              disabled={creatingWorkspace}
              onclick={() => (createDialogOpen = false)}
            >
              Cancel
            </Button>
            <Button type="submit" variant="outline" size="sm" disabled={creatingWorkspace}>
              Create workspace
            </Button>
          </DialogFooter>
        </form>
        <DialogDismiss>
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            class="size-4"
            aria-hidden="true"
          >
            <path d="M18 6 6 18" />
            <path d="m6 6 12 12" />
          </svg>
        </DialogDismiss>
      </DialogContent>
    </Dialog>
  {/if}
</AppShell>
