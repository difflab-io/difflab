<script lang="ts">
  import { goto } from '$app/navigation'
  import {
    Select,
    SelectContent,
    SelectIndicator,
    SelectItem,
    SelectItemIndicator,
    SelectItemText,
    SelectTrigger,
  } from '@cloudvoyant/helical-svelte'
  import { Bot, Check, ChevronDown, User, UserCheck, Users } from 'lucide-svelte'
  import { metricsStyles } from './styles.js'

  type ActorValue = 'all' | 'mine' | 'human' | 'bot'

  type Props = {
    owner: string
    workspaceKey?: string | null
    repoFilter?: string | null
    tab: 'analytics' | 'data'
    granularity: 'week' | 'month' | 'year'
    from: string
    to: string
    orgCreatedAt?: string | null
    executorType?: 'human' | 'bot' | null
    mine?: boolean
    slice?: string | null
  }

  let {
    owner,
    workspaceKey = null,
    repoFilter = null,
    tab,
    granularity,
    from,
    to,
    orgCreatedAt = null,
    executorType = null,
    mine = false,
    slice = null,
  }: Props = $props()

  let fromDate = $state('')
  let toDate = $state('')

  $effect(() => {
    fromDate = from
    toDate = to
  })

  const basePath = $derived(
    workspaceKey
      ? `/${encodeURIComponent(owner)}/${encodeURIComponent(workspaceKey)}/metrics`
      : `/${encodeURIComponent(owner)}/metrics`,
  )

  const activeActor = $derived<ActorValue>(
    mine ? 'mine' : executorType === 'human' ? 'human' : executorType === 'bot' ? 'bot' : 'all',
  )

  const actorItems: Array<{ value: ActorValue; label: string }> = [
    { value: 'all', label: 'All' },
    { value: 'mine', label: 'Mine' },
    { value: 'human', label: 'Humans' },
    { value: 'bot', label: 'Bots' },
  ]

  const activeActorLabel = $derived(
    actorItems.find((i) => i.value === activeActor)?.label ?? 'All',
  )

  function buildUrl(overrides: Record<string, string | null | undefined>): string {
    const params = new URLSearchParams()
    const merged: Record<string, string | null | undefined> = {
      repoFilter: repoFilter ?? undefined,
      granularity,
      from: fromDate || from,
      to: toDate || to,
      executorType: executorType ?? undefined,
      mine: mine ? 'true' : undefined,
      tab,
      slice: slice && slice !== 'off' ? slice : undefined,
      ...overrides,
    }
    for (const [k, v] of Object.entries(merged)) {
      if (v) params.set(k, v)
    }
    const qs = params.toString()
    return qs ? `${basePath}?${qs}` : basePath
  }

  function handleActorChange(next: string | undefined) {
    if (next === 'mine') {
      void goto(buildUrl({ mine: 'true', executorType: null }))
    } else if (next === 'human') {
      void goto(buildUrl({ mine: null, executorType: 'human' }))
    } else if (next === 'bot') {
      void goto(buildUrl({ mine: null, executorType: 'bot' }))
    } else {
      void goto(buildUrl({ mine: null, executorType: null }))
    }
  }
</script>

<div class="flex flex-wrap items-center gap-1.5">
  <Select
    items={actorItems}
    value={[activeActor]}
    size="sm"
    onValueChange={(d) => handleActorChange(d.value[0])}
    class="w-auto min-w-0"
  >
    <SelectTrigger
      aria-label="Filter by actor"
      title="Filter by actor (team, mine, humans, bots)"
      class={metricsStyles.selectTrigger}
    >
      {#if activeActor === 'mine'}
        <User class="size-3 text-muted-foreground" aria-hidden="true" />
      {:else if activeActor === 'human'}
        <UserCheck class="size-3 text-muted-foreground" aria-hidden="true" />
      {:else if activeActor === 'bot'}
        <Bot class="size-3 text-muted-foreground" aria-hidden="true" />
      {:else}
        <Users class="size-3 text-muted-foreground" aria-hidden="true" />
      {/if}
      <span>{activeActorLabel}</span>
      <SelectIndicator>
        <ChevronDown class="size-3 text-muted-foreground" aria-hidden="true" />
      </SelectIndicator>
    </SelectTrigger>
    <SelectContent class="min-w-32">
      {#each actorItems as item (item.value)}
        <SelectItem {item}>
          <span class="inline-flex items-center gap-1.5">
            {#if item.value === 'mine'}
              <User class="size-3 text-muted-foreground" aria-hidden="true" />
            {:else if item.value === 'human'}
              <UserCheck class="size-3 text-muted-foreground" aria-hidden="true" />
            {:else if item.value === 'bot'}
              <Bot class="size-3 text-muted-foreground" aria-hidden="true" />
            {:else}
              <Users class="size-3 text-muted-foreground" aria-hidden="true" />
            {/if}
            <SelectItemText>{item.label}</SelectItemText>
          </span>
          <SelectItemIndicator>
            <Check class="size-3" aria-hidden="true" />
          </SelectItemIndicator>
        </SelectItem>
      {/each}
    </SelectContent>
  </Select>

  <input
    type="date"
    aria-label="From date"
    class={metricsStyles.dateInput}
    min={orgCreatedAt?.slice(0, 10)}
    bind:value={fromDate}
    onchange={() => void goto(buildUrl({ from: fromDate }))}
  />
  <span class="text-muted-foreground">–</span>
  <input
    type="date"
    aria-label="To date"
    class={metricsStyles.dateInput}
    bind:value={toDate}
    onchange={() => void goto(buildUrl({ to: toDate }))}
  />
</div>
