<script lang="ts">
  import { Tabs, TabsList, TabsTrigger } from '@cloudvoyant/helical-svelte'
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
    ownerType?: 'user' | 'team' | null
    executorType?: 'human' | 'bot' | null
    mine?: boolean
    harness?: string | null
    model?: string | null
  }

  let {
    basePath,
    repoFilter = null,
    tab,
    granularity,
    from,
    to,
    ownerType = null,
    executorType = null,
    mine = false,
    harness = null,
    model = null,
  }: Props = $props()

  function buildTabUrl(nextTab: 'analytics' | 'data'): string {
    const params = new URLSearchParams()
    if (repoFilter) params.set('repoFilter', repoFilter)
    params.set('granularity', granularity)
    if (from) params.set('from', from)
    if (to) params.set('to', to)
    if (ownerType) params.set('ownerType', ownerType)
    if (executorType) params.set('executorType', executorType)
    if (mine) params.set('mine', 'true')
    if (harness) params.set('harness', harness)
    if (model) params.set('model', model)
    params.set('tab', nextTab)
    return `${basePath}?${params.toString()}`
  }
</script>

<div class={metricsStyles.tabsTrack}>
  <Tabs
    value={tab}
    onValueChange={(details) => {
      const next = details.value
      if (next === 'analytics' || next === 'data') {
        void goto(buildTabUrl(next), { replaceState: true, noScroll: true })
      }
    }}
    class="gap-0"
  >
    <TabsList aria-label="Metrics views" class={metricsStyles.tabsList}>
      <TabsTrigger value="analytics" class={metricsStyles.tabTrigger}>
        <LineChart class="size-3" aria-hidden="true" />
        Analytics
      </TabsTrigger>
      <TabsTrigger value="data" class={metricsStyles.tabTrigger}>
        <Table2 class="size-3" aria-hidden="true" />
        Data
      </TabsTrigger>
    </TabsList>
  </Tabs>
</div>
