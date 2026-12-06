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
  import type { PageData } from './$types.js'

  let { data }: { data: PageData } = $props()

  const basePath = $derived(
    data.workspace
      ? `/${encodeURIComponent(data.owner)}/${encodeURIComponent(data.workspace.key)}`
      : `/${encodeURIComponent(data.owner)}`,
  )
</script>

{#if data.workspace}
  <VStack class="gap-6">
    <Card>
      <CardHeader>
        <CardTitle>Repositories</CardTitle>
        <CardDescription>
          Git remotes linked to {data.workspace.name} ({data.workspace.key}).
        </CardDescription>
      </CardHeader>
      <CardBody>
        {#if data.workspace.gitRemotes.length === 0}
          <p class="text-sm text-muted-foreground">No linked repositories yet.</p>
        {:else}
          <div class="overflow-x-auto">
            <table class="w-full text-left text-sm">
              <thead>
                <tr class="border-b border-border text-xs text-muted-foreground">
                  <th class="py-2 pr-4 font-medium">Slug</th>
                  <th class="py-2 font-medium">Remote URL</th>
                </tr>
              </thead>
              <tbody>
                {#each data.workspace.gitRemotes as remote (remote.id)}
                  <tr class="border-b border-border/50">
                    <td class="py-2 pr-4 font-mono text-xs">
                      <a
                        href={`${basePath}/plans?repoFilter=${encodeURIComponent(remote.slug)}`}
                        class="hover:underline"
                      >
                        {remote.slug}
                      </a>
                    </td>
                    <td class="py-2 text-xs text-muted-foreground">{remote.remoteUrl}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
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
            <a href={`${basePath}/plans`} class="text-sm font-medium underline">
              {data.recentPlan.title}
            </a>
            <p class="mt-1 text-xs text-muted-foreground">
              {data.recentPlan.repoSlug} · {data.recentPlan.status ?? 'draft'}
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
            <a href={`${basePath}/flows`} class="text-sm font-medium underline">
              {data.recentFlow.title}
            </a>
            <p class="mt-1 text-xs text-muted-foreground">
              {data.recentFlow.repoSlug} · {data.recentFlow.status ?? 'running'}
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
            <a href={`${basePath}/reviews`} class="text-sm font-medium underline">
              {data.recentReview.title}
            </a>
            <p class="mt-1 text-xs text-muted-foreground">
              {data.recentReview.repoSlug} · {data.recentReview.status ?? 'open'}
            </p>
          {:else}
            <p class="text-xs text-muted-foreground">No reviews yet.</p>
          {/if}
        </CardBody>
      </Card>
    </div>
  </VStack>
{/if}
