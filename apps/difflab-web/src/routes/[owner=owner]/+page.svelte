<script lang="ts">
  import {
    Badge,
    Card,
    CardBody,
    CardDescription,
    CardHeader,
    CardTitle,
    HStack,
    VStack,
  } from '@cloudvoyant/helical-svelte'
  import { AppShell } from '@difflab/ui'
  import type { PageData } from './$types.js'

  let { data }: { data: PageData } = $props()

  const ownerPath = $derived(`/${encodeURIComponent(data.owner)}`)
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
        <CardTitle>Workspaces</CardTitle>
        <CardDescription>
          Select a workspace under {data.ownerName} ({data.owner}) to narrow Plans, Flows, and
          Reviews, or browse org-wide from the sidebar.
        </CardDescription>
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
              <a
                href={`${ownerPath}/${encodeURIComponent(ws.key)}`}
                class="flex items-center justify-between rounded-md border border-border p-3 transition-colors hover:bg-muted/50"
              >
                <div>
                  <div class="text-sm font-medium text-foreground">{ws.name}</div>
                  <div class="font-mono text-xs text-muted-foreground">{ws.key}</div>
                </div>
                {#if data.mode === 'cloud'}
                  <Badge variant="outline">{ws.visibility}</Badge>
                {/if}
              </a>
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
</AppShell>
