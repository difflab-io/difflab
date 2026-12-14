<!-- Analytics view composer backed by `MetricsAnalyticsPresenter`, `MetricsTabLayout`, `AnalyticSliceSelect`, and focused chart components. -->
<script lang="ts">
  import { goto } from '$app/navigation'
  import { HStack } from '@cloudvoyant/helical-svelte'
  import { Download } from 'lucide-svelte'
  import type { MetricsApiPayload } from '$lib/server/api/services/metrics/index.js'
  import AnalyticSliceSelect from './AnalyticSliceSelect.svelte'
  import {
    CatalogBadgeIcon,
    DefectRateChart,
    EfficiencyScatterChart,
    FlowsOverTimeChart,
    LaborSavedChart,
    LocChangedChart,
    PrsMergedChart,
    SliceBreakdownTable,
    SpendTokensChart,
  } from './charts/index.js'
  import MetricsFilterControls from './MetricsFilterControls.svelte'
  import MetricsTabLayout from './MetricsTabLayout.svelte'
  import ModelSpendPanel from './ModelSpendPanel.svelte'
  import { MetricsAnalyticsPresenter } from './presenter.svelte.js'
  import { metricsStyles } from './styles.js'
  import type { SliceDimension } from './view-models/index.js'
  import WorkItemDetailDrawer from './WorkItemDetailDrawer.svelte'
  import WorkItemsCharts from './WorkItemsCharts.svelte'

  type Props = {
    metrics: MetricsApiPayload
    owner: string
    workspaceKey?: string | null
    repoFilter?: string | null
    fromDate: string
    toDate: string
    ownerType?: 'user' | 'team' | null
    executorType?: 'human' | 'bot' | null
    mine?: boolean
    harness?: string | null
    model?: string | null
    initialSlice?: SliceDimension
  }

  let {
    metrics,
    owner,
    workspaceKey = null,
    repoFilter = null,
    fromDate,
    toDate,
    ownerType = null,
    executorType = null,
    mine = false,
    harness = null,
    model = null,
    initialSlice = 'off',
  }: Props = $props()

  const presenter = new MetricsAnalyticsPresenter(() => ({
    metrics,
    owner,
    workspaceKey,
    repoFilter,
    fromDate,
    toDate,
    ownerType,
    executorType,
    mine,
    harness,
    model,
    initialSlice,
  }))

  $effect(() => {
    presenter.syncSliceValidity()
  })

  const showLegendFooter = $derived(
    presenter.effectiveSeriesMode === 'children' && presenter.children.length > 0,
  )
</script>

{#snippet legendFooter()}
  <HStack class="flex-wrap justify-end gap-1 font-mono text-[10px]">
    {#each presenter.children as child (child.key)}
      <button
        type="button"
        class={metricsStyles.legendChip}
        style={`opacity: ${presenter.hoveredSeries && presenter.hoveredSeries !== child.key ? 0.3 : 1}`}
        onmouseenter={() => (presenter.hoveredSeries = child.key)}
        onmouseleave={() => (presenter.hoveredSeries = null)}
        onclick={() => {
          const href = presenter.childHref(child)
          if (href) void goto(href)
        }}
      >
        {#if presenter.childGroupBy === 'harness' && !child.isOther && child.key !== 'unrecorded'}
          <CatalogBadgeIcon kind="harness" slug={child.key} size={13} />
        {:else if presenter.childGroupBy === 'model' && !child.isOther && child.key !== 'unrecorded'}
          <CatalogBadgeIcon kind="model" slug={child.key} color={child.color} size={13} />
        {:else}
          <span class="inline-block size-2 rounded-full" style={`background: ${child.color}`}
          ></span>
        {/if}
        <span class="text-foreground">{child.label}</span>
        <span class="text-muted-foreground">({child.runs})</span>
      </button>
    {/each}
  </HStack>
{/snippet}

<MetricsTabLayout
  sidebarOpen={Boolean(presenter.selectedWorkItem)}
  sidebarLabel={presenter.selectedWorkItem
    ? `Work item ${presenter.selectedWorkItem.displayRef}`
    : 'Work item detail'}
  onSidebarOpenChange={(open) => {
    if (!open) presenter.selectedWorkItem = null
  }}
  footer={showLegendFooter ? legendFooter : undefined}
  footerLabel="Series legend"
>
  {#snippet toolbarLeft()}
    <AnalyticSliceSelect
      items={presenter.sliceSelectItems}
      value={presenter.effectiveSliceBy}
      onChange={(next) => {
        presenter.sliceBy = next
        presenter.hoveredSeries = null
      }}
    />

    <div class={metricsStyles.segmented} role="group" aria-label="Time granularity">
      {#each ['week', 'month', 'year'] as const as g (g)}
        <a
          href={presenter.buildGranularityUrl(g)}
          class={metrics.granularity === g
            ? metricsStyles.segmentedItemActive
            : metricsStyles.segmentedItem}
        >
          {g === 'week' ? 'W' : g === 'month' ? 'M' : 'Y'}
        </a>
      {/each}
    </div>
  {/snippet}

  {#snippet toolbarRight()}
    <MetricsFilterControls
      {owner}
      {workspaceKey}
      {repoFilter}
      tab="analytics"
      granularity={metrics.granularity}
      from={fromDate}
      to={toDate}
      orgCreatedAt={metrics.orgCreatedAt}
      {ownerType}
      {executorType}
      {mine}
      {harness}
      {model}
      availableHarnesses={metrics.availableHarnesses}
      availableModels={metrics.availableModels}
      slice={presenter.effectiveSliceBy}
    />
    <a
      href={presenter.buildAggregateCsvHref()}
      download
      aria-label="Export CSV"
      title="Export metrics as CSV"
      class={`${metricsStyles.exportLink} px-1.5`}
    >
      <Download class="size-3" aria-hidden="true" />
    </a>
  {/snippet}

  <div class={metricsStyles.chartsGrid}>
    <FlowsOverTimeChart {presenter} />
    <PrsMergedChart {presenter} />
    <SpendTokensChart {presenter} />
    <LaborSavedChart {presenter} />
    <LocChangedChart {presenter} />
    <DefectRateChart {presenter} />
  </div>

  <WorkItemsCharts
    summary={presenter.workItemsSummary}
    sliceBy={presenter.effectiveSliceBy}
    hoveredSeries={presenter.hoveredSeries}
    onHoverSeries={(key) => (presenter.hoveredSeries = key)}
    onSelectItem={(item) => (presenter.selectedWorkItem = item)}
  />

  <EfficiencyScatterChart {presenter} />

  <ModelSpendPanel
    runs={presenter.enrichedRuns}
    sliceBy={presenter.effectiveSliceBy}
    onSelectSlice={(sliceKey) => {
      const found = presenter.children.find((c) => c.key === sliceKey)
      if (found) {
        const href = presenter.childHref(found)
        if (href) void goto(href)
      }
    }}
  />

  <SliceBreakdownTable {presenter} />

  {#snippet sidebar()}
    <WorkItemDetailDrawer
      item={presenter.selectedWorkItem}
      {owner}
      {fromDate}
      {toDate}
      granularity={metrics.granularity}
      onClose={() => (presenter.selectedWorkItem = null)}
    />
  {/snippet}
</MetricsTabLayout>
