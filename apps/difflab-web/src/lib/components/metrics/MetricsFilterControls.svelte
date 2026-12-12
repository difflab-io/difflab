<script lang="ts">
  import { goto } from '$app/navigation'
  import { metricsStyles } from './styles.js'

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
</script>

<div class="flex flex-wrap items-center gap-1.5">
  <div class={metricsStyles.segmented} aria-label="Attribution filter">
    <button
      type="button"
      class={!mine ? metricsStyles.segmentedItemActive : metricsStyles.segmentedItem}
      onclick={() => void goto(buildUrl({ mine: null }))}
    >
      Team
    </button>
    <button
      type="button"
      class={mine ? metricsStyles.segmentedItemActive : metricsStyles.segmentedItem}
      onclick={() => void goto(buildUrl({ mine: 'true' }))}
    >
      Mine
    </button>
  </div>

  <div class={metricsStyles.segmented} aria-label="Executor filter">
    {#each [{ id: null, label: 'All' }, { id: 'human', label: 'Human' }, { id: 'bot', label: 'Bot' }] as const as opt (opt.label)}
      <button
        type="button"
        class={executorType === opt.id
          ? metricsStyles.segmentedItemActive
          : metricsStyles.segmentedItem}
        onclick={() => void goto(buildUrl({ executorType: opt.id }))}
      >
        {opt.label}
      </button>
    {/each}
  </div>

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
