<script lang="ts">
  import { goto } from '$app/navigation'
  import { Download, LineChart, Table2 } from 'lucide-svelte'
  import { metricsStyles } from './styles.js'

  type Props = {
    basePath: string
    workspaceKey?: string | null
    repoFilter?: string | null
    tab: 'analytics' | 'data'
    granularity: 'week' | 'month' | 'year'
    from: string
    to: string
    orgCreatedAt?: string | null
    executorType?: 'human' | 'bot' | null
    mine?: boolean
  }

  let {
    basePath,
    workspaceKey = null,
    repoFilter = null,
    tab,
    granularity,
    from,
    to,
    orgCreatedAt = null,
    executorType = null,
    mine = false,
  }: Props = $props()

  let fromDate = $state('')
  let toDate = $state('')

  $effect(() => {
    fromDate = from
    toDate = to
  })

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
      ...overrides,
    }
    for (const [k, v] of Object.entries(merged)) {
      if (v) params.set(k, v)
    }
    const qs = params.toString()
    return qs ? `${basePath}?${qs}` : basePath
  }

  function buildCsvHref(): string {
    const params = new URLSearchParams()
    if (workspaceKey) params.set('workspaceKey', workspaceKey)
    if (repoFilter) params.set('repoFilter', repoFilter)
    if (executorType) params.set('executorType', executorType)
    if (mine) params.set('mine', 'true')
    params.set('granularity', granularity)
    if (fromDate) params.set('from', fromDate)
    if (toDate) params.set('to', toDate)
    params.set('format', 'csv')
    return `/api/metrics?${params.toString()}`
  }
</script>

<div class={metricsStyles.topbarControls}>
  <div class={metricsStyles.segmented} role="tablist" aria-label="Metrics views">
    <button
      type="button"
      role="tab"
      aria-selected={tab === 'analytics'}
      class={`inline-flex items-center gap-1 ${tab === 'analytics' ? metricsStyles.segmentedItemActive : metricsStyles.segmentedItem}`}
      onclick={() => void goto(buildUrl({ tab: 'analytics' }), { replaceState: true, noScroll: true })}
    >
      <LineChart class="size-3" aria-hidden="true" />
      Analytics
    </button>
    <button
      type="button"
      role="tab"
      aria-selected={tab === 'data'}
      class={`inline-flex items-center gap-1 ${tab === 'data' ? metricsStyles.segmentedItemActive : metricsStyles.segmentedItem}`}
      onclick={() => void goto(buildUrl({ tab: 'data' }), { replaceState: true, noScroll: true })}
    >
      <Table2 class="size-3" aria-hidden="true" />
      Data
    </button>
  </div>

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

  {#if tab === 'analytics'}
    <div class={metricsStyles.segmented} aria-label="Granularity">
      {#each [{ id: 'week', label: 'W' }, { id: 'month', label: 'M' }, { id: 'year', label: 'Y' }] as const as g (g.id)}
        <button
          type="button"
          class={granularity === g.id
            ? metricsStyles.segmentedItemActive
            : metricsStyles.segmentedItem}
          onclick={() => void goto(buildUrl({ granularity: g.id }))}
        >
          {g.label}
        </button>
      {/each}
    </div>
  {/if}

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

  {#if tab === 'analytics'}
    <a href={buildCsvHref()} download class={metricsStyles.exportLink}>
      <Download class="size-3" aria-hidden="true" />
      CSV
    </a>
  {/if}
</div>
