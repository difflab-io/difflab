<script lang="ts">
  import { goto } from '$app/navigation'
  import { LineChart, Table2 } from 'lucide-svelte'
  import { metricsStyles } from './styles.js'

  type Props = {
    basePath: string
    repoFilter?: string | null
    tab: 'analytics' | 'data'
    granularity: 'week' | 'month' | 'year'
    from: string
    to: string
    executorType?: 'human' | 'bot' | null
    mine?: boolean
  }

  let {
    basePath,
    repoFilter = null,
    tab,
    granularity,
    from,
    to,
    executorType = null,
    mine = false,
  }: Props = $props()

  function buildTabUrl(nextTab: 'analytics' | 'data'): string {
    const params = new URLSearchParams()
    if (repoFilter) params.set('repoFilter', repoFilter)
    params.set('granularity', granularity)
    if (from) params.set('from', from)
    if (to) params.set('to', to)
    if (executorType) params.set('executorType', executorType)
    if (mine) params.set('mine', 'true')
    params.set('tab', nextTab)
    return `${basePath}?${params.toString()}`
  }
</script>

<div class={metricsStyles.segmented} role="tablist" aria-label="Metrics views">
  <button
    type="button"
    role="tab"
    aria-selected={tab === 'analytics'}
    class={`inline-flex items-center gap-1 ${tab === 'analytics' ? metricsStyles.segmentedItemActive : metricsStyles.segmentedItem}`}
    onclick={() => void goto(buildTabUrl('analytics'), { replaceState: true, noScroll: true })}
  >
    <LineChart class="size-3" aria-hidden="true" />
    Analytics
  </button>
  <button
    type="button"
    role="tab"
    aria-selected={tab === 'data'}
    class={`inline-flex items-center gap-1 ${tab === 'data' ? metricsStyles.segmentedItemActive : metricsStyles.segmentedItem}`}
    onclick={() => void goto(buildTabUrl('data'), { replaceState: true, noScroll: true })}
  >
    <Table2 class="size-3" aria-hidden="true" />
    Data
  </button>
</div>
