<script lang="ts">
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
    return `${basePath}/${nextTab}?${params.toString()}`
  }

  const analyticsHref = $derived(buildTabUrl('analytics'))
  const dataHref = $derived(buildTabUrl('data'))
</script>

<nav aria-label="Metrics views" class={metricsStyles.tabsTrack}>
  <div role="tablist" aria-label="Metrics views" class={metricsStyles.tabsList}>
    <a
      role="tab"
      aria-selected={tab === 'analytics'}
      href={analyticsHref}
      data-sveltekit-replacestate
      data-sveltekit-noscroll
      class={`${metricsStyles.tabTrigger} inline-flex items-center gap-1.5 aria-selected:bg-background aria-selected:shadow-xs`}
    >
      <LineChart class="size-3" aria-hidden="true" />
      Analytics
    </a>
    <a
      role="tab"
      aria-selected={tab === 'data'}
      href={dataHref}
      data-sveltekit-replacestate
      data-sveltekit-noscroll
      class={`${metricsStyles.tabTrigger} inline-flex items-center gap-1.5 aria-selected:bg-background aria-selected:shadow-xs`}
    >
      <Table2 class="size-3" aria-hidden="true" />
      Data
    </a>
  </div>
</nav>
