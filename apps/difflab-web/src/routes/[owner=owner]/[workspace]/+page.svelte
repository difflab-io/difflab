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
  import { ForgeIcon, parseRepoRemote } from '@difflab/ui'
  import type { PageData } from './$types.js'

  let { data }: { data: PageData } = $props()

  const basePath = $derived(
    data.workspace
      ? `/${encodeURIComponent(data.owner)}/${encodeURIComponent(data.workspace.key)}`
      : `/${encodeURIComponent(data.owner)}`,
  )

  const repoQuery = $derived(
    data.repoFilter ? `?repoFilter=${encodeURIComponent(data.repoFilter)}` : '',
  )

  const activeRemote = $derived(
    data.repoFilter && data.workspace
      ? (data.workspace.gitRemotes.find((r) => r.slug === data.repoFilter) ?? null)
      : null,
  )

  const activeRepoInfo = $derived(
    data.repoFilter ? parseRepoRemote(activeRemote?.remoteUrl ?? null, data.repoFilter) : null,
  )

  const canManageRepos = $derived(data.mode === 'local' || data.userLabel !== null)

  let addDialogOpen = $state(false)
  let newRemoteUrl = $state('')
  let submittingRepo = $state(false)
  let addRepoError = $state<string | null>(null)

  function openAddDialog() {
    newRemoteUrl = ''
    addRepoError = null
    submittingRepo = false
    addDialogOpen = true
  }

  async function handleAddRepo(event: SubmitEvent) {
    event.preventDefault()
    if (!data.workspace) return
    const trimmed = newRemoteUrl.trim()
    if (!trimmed) {
      addRepoError = 'Repository URL is required'
      return
    }
    submittingRepo = true
    addRepoError = null
    try {
      const headers: Record<string, string> =
        data.mode === 'cloud'
          ? { 'content-type': 'application/json', 'x-difflab-org': data.owner }
          : { 'content-type': 'application/json' }
      const response = await fetch(
        `/api/workspaces/${encodeURIComponent(data.workspace.key)}/repositories`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ remoteUrl: trimmed }),
        },
      )
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: string } | null
        throw new Error(payload?.error || `Failed to link repository (${response.status})`)
      }
      addDialogOpen = false
      await invalidateAll()
    } catch (err) {
      addRepoError = err instanceof Error ? err.message : 'Failed to link repository'
    } finally {
      submittingRepo = false
    }
  }
</script>

{#if data.workspace}
  <VStack class="gap-6">
    {#if data.repoFilter && activeRepoInfo}
      <Card>
        <CardHeader>
          <HStack class="flex-wrap items-center justify-between gap-3">
            <div class="flex min-w-0 items-center gap-2.5">
              <ForgeIcon forge={activeRepoInfo.forge} size={18} />
              <div class="min-w-0">
                <CardTitle class="truncate">{activeRepoInfo.displayName}</CardTitle>
                <CardDescription class="truncate">
                  {activeRemote?.remoteUrl ?? activeRepoInfo.host ?? data.repoFilter}
                </CardDescription>
              </div>
            </div>
            <HStack class="shrink-0 items-center gap-2">
              <a
                href={basePath}
                class="inline-flex h-7 items-center rounded border border-border px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                All repositories
              </a>
              {#if activeRepoInfo.webUrl}
                <a
                  href={activeRepoInfo.webUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  class="inline-flex h-7 items-center gap-1.5 rounded border border-border px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted"
                >
                  <span>Open repository</span>
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.75"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    class="size-3"
                    aria-hidden="true"
                  >
                    <path d="M15 3h6v6" />
                    <path d="M10 14 21 3" />
                    <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                  </svg>
                </a>
              {/if}
            </HStack>
          </HStack>
        </CardHeader>
      </Card>
    {:else}
      <Card>
        <CardHeader>
          <HStack class="items-center justify-between gap-2">
            <div>
              <CardTitle>Repositories</CardTitle>
              <CardDescription>
                Git remotes linked to {data.workspace.name}. Select a repository to narrow plans,
                reviews, and flows.
              </CardDescription>
            </div>
            {#if canManageRepos}
              <Button type="button" variant="outline" size="sm" onclick={openAddDialog}>
                Add repository
              </Button>
            {/if}
          </HStack>
        </CardHeader>
        <CardBody>
          {#if data.workspace.gitRemotes.length === 0}
            <p class="text-sm text-muted-foreground">
              No linked repositories yet. Add a remote URL from any Git forge to link it to this
              workspace.
            </p>
          {:else}
            <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
              {#each data.workspace.gitRemotes as remote (remote.id)}
                {@const repo = parseRepoRemote(remote.remoteUrl, remote.slug)}
                <div
                  class="flex items-center justify-between gap-2 rounded-md border border-border p-3 transition-colors hover:bg-muted/50"
                >
                  <a
                    href={`${basePath}?repoFilter=${encodeURIComponent(remote.slug)}`}
                    class="flex min-w-0 flex-1 items-center gap-2.5"
                    title={remote.remoteUrl}
                  >
                    <ForgeIcon forge={repo.forge} size={16} />
                    <div class="min-w-0">
                      <div class="truncate text-sm font-medium text-foreground">
                        {repo.displayName}
                      </div>
                      <div class="truncate font-mono text-xs text-muted-foreground">
                        {repo.host || remote.remoteUrl}
                      </div>
                    </div>
                  </a>
                  {#if repo.webUrl}
                    <a
                      href={repo.webUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      class="inline-flex size-7 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                      aria-label={`Open ${repo.displayName} in new tab`}
                      title={`Open ${repo.displayName} in new tab`}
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
                        <path d="M15 3h6v6" />
                        <path d="M10 14 21 3" />
                        <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                      </svg>
                    </a>
                  {/if}
                </div>
              {/each}
            </div>
          {/if}
        </CardBody>
      </Card>
    {/if}

    <div class="grid grid-cols-1 gap-4 md:grid-cols-3">
      <Card>
        <CardHeader>
          <HStack class="items-center justify-between">
            <CardTitle class="text-sm">Plans</CardTitle>
            <Badge variant="outline">
              {data.activePlanCount} active · {data.planCount} total
            </Badge>
          </HStack>
        </CardHeader>
        <CardBody>
          {#if data.recentPlan}
            <a href={`${basePath}/plans${repoQuery}`} class="text-sm font-medium underline">
              {data.recentPlan.title}
            </a>
            <p class="mt-1 text-xs text-muted-foreground">
              {parseRepoRemote(null, data.recentPlan.repoSlug).displayName} · {data.recentPlan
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
            <CardTitle class="text-sm">Reviews</CardTitle>
            <Badge variant="outline">
              {data.activeReviewCount} active · {data.reviewCount} total
            </Badge>
          </HStack>
        </CardHeader>
        <CardBody>
          {#if data.recentReview}
            <a href={`${basePath}/reviews${repoQuery}`} class="text-sm font-medium underline">
              {data.recentReview.title}
            </a>
            <p class="mt-1 text-xs text-muted-foreground">
              {parseRepoRemote(null, data.recentReview.repoSlug).displayName} · {data.recentReview
                .status ?? 'open'}
            </p>
          {:else}
            <p class="text-xs text-muted-foreground">No reviews yet.</p>
          {/if}
        </CardBody>
      </Card>

      <Card>
        <CardHeader>
          <HStack class="items-center justify-between">
            <CardTitle class="text-sm">Flows</CardTitle>
            <Badge variant="outline">
              {data.activeFlowCount} active · {data.flowCount} total
            </Badge>
          </HStack>
        </CardHeader>
        <CardBody>
          {#if data.recentFlow}
            <a href={`${basePath}/flows${repoQuery}`} class="text-sm font-medium underline">
              {data.recentFlow.title}
            </a>
            <p class="mt-1 text-xs text-muted-foreground">
              {parseRepoRemote(null, data.recentFlow.repoSlug).displayName} · {data.recentFlow
                .status ?? 'running'}
            </p>
          {:else}
            <p class="text-xs text-muted-foreground">No flow runs yet.</p>
          {/if}
        </CardBody>
      </Card>
    </div>
  </VStack>

  {#if addDialogOpen}
    <Dialog
      open={true}
      onOpenChange={({ open }) => {
        if (!open) addDialogOpen = false
      }}
    >
      <DialogBackdrop />
      <DialogContent class="max-w-md">
        <DialogHeader>
          <DialogTitle>Add Repository</DialogTitle>
        </DialogHeader>
        <form class="flex flex-col gap-3" onsubmit={handleAddRepo}>
          <Field>
            <FieldLabel>Git Remote URL</FieldLabel>
            <Input
              size="sm"
              type="text"
              aria-label="Git remote URL"
              placeholder="https://github.com/org/repo.git or git@gitlab.com:org/repo.git"
              value={newRemoteUrl}
              oninput={(event) => {
                newRemoteUrl = event.currentTarget.value
                addRepoError = null
              }}
            />
          </Field>
          {#if addRepoError}
            <Notice variant="error" class="text-xs">{addRepoError}</Notice>
          {/if}
          <DialogFooter>
            <Button
              type="button"
              variant="text"
              size="sm"
              disabled={submittingRepo}
              onclick={() => (addDialogOpen = false)}
            >
              Cancel
            </Button>
            <Button type="submit" variant="outline" size="sm" disabled={submittingRepo}>
              Add repository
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
{/if}
