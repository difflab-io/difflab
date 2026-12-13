<!-- Analytics view composer backed by `MetricsAnalyticsPresenter`, focused per-chart components, and Helical right `Sidebar`. -->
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
    Sidebar,
    SidebarProvider,
  } from '@cloudvoyant/helical-svelte'
  import {
    Building2,
    Check,
    ChevronDown,
    Cpu,
    Download,
    FolderGit2,
    Layers,
    Terminal,
    UserCheck,
    Workflow,
  } from 'lucide-svelte'
  import type { SliceDimension } from '$lib/metrics/view-models.js'
  import { MetricsAnalyticsPresenter } from '$lib/metrics/presenter.svelte.js'
  import type { MetricsApiPayload } from '$lib/server/api/services/metrics/index.js'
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
  import ModelSpendPanel from './ModelSpendPanel.svelte'
  import { metricsStyles } from './styles.js'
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
</script>

<div class="flex min-h-0 flex-1 flex-col">
  <!-- 1. Analytics Secondary Toolbar (docked flush under topnav, icon-driven) -->
  <div class={metricsStyles.secondaryToolbar}>
    <div class="flex flex-wrap items-center gap-2">
      {#if presenter.sliceSelectItems.length > 1}
        <Select
          items={presenter.sliceSelectItems}
          value={[presenter.effectiveSliceBy]}
          size="sm"
          onValueChange={(details) => {
            const next = details.value[0] as SliceDimension | undefined
            if (next) {
              presenter.sliceBy = next
              presenter.hoveredSeries = null
            }
          }}
          class="w-auto min-w-0"
        >
          <SelectTrigger
            aria-label="Slice charts by dimension"
            title="Slice charts"
            class={metricsStyles.selectTrigger}
          >
            {#if presenter.effectiveSliceBy === 'workspace'}
              <Building2 class="size-3 text-muted-foreground" aria-hidden="true" />
            {:else if presenter.effectiveSliceBy === 'repo'}
              <FolderGit2 class="size-3 text-muted-foreground" aria-hidden="true" />
            {:else if presenter.effectiveSliceBy === 'flow'}
              <Workflow class="size-3 text-muted-foreground" aria-hidden="true" />
            {:else if presenter.effectiveSliceBy === 'ownership'}
              <UserCheck class="size-3 text-muted-foreground" aria-hidden="true" />
            {:else if presenter.effectiveSliceBy === 'harness'}
              <Terminal class="size-3 text-muted-foreground" aria-hidden="true" />
            {:else if presenter.effectiveSliceBy === 'model'}
              <Cpu class="size-3 text-muted-foreground" aria-hidden="true" />
            {:else}
              <Layers class="size-3 text-muted-foreground" aria-hidden="true" />
            {/if}
            <span>
              {presenter.sliceSelectItems.find((i) => i.value === presenter.effectiveSliceBy)
                ?.label ?? 'All'}
            </span>
            <SelectIndicator>
              <ChevronDown class="size-3 text-muted-foreground" aria-hidden="true" />
            </SelectIndicator>
          </SelectTrigger>
          <SelectContent class="min-w-36">
            {#each presenter.sliceSelectItems as item (item.value)}
              <SelectItem {item} class="justify-between gap-2">
                <span class="inline-flex items-center gap-1.5">
                  {#if item.value === 'workspace'}
                    <Building2 class="size-3 text-muted-foreground" aria-hidden="true" />
                  {:else if item.value === 'repo'}
                    <FolderGit2 class="size-3 text-muted-foreground" aria-hidden="true" />
                  {:else if item.value === 'flow'}
                    <Workflow class="size-3 text-muted-foreground" aria-hidden="true" />
                  {:else if item.value === 'ownership'}
                    <UserCheck class="size-3 text-muted-foreground" aria-hidden="true" />
                  {:else if item.value === 'harness'}
                    <Terminal class="size-3 text-muted-foreground" aria-hidden="true" />
                  {:else if item.value === 'model'}
                    <Cpu class="size-3 text-muted-foreground" aria-hidden="true" />
                  {:else}
                    <Layers class="size-3 text-muted-foreground" aria-hidden="true" />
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
      {/if}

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
    </div>

    <div class="flex flex-wrap items-center gap-2">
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
    </div>
  </div>

  <!-- Scrollable Analytics Canvas with Helical nested right Sidebar -->
  <div class="relative flex min-h-0 flex-1 overflow-hidden">
    <div class="min-w-0 flex-1 overflow-y-auto p-6">
      <div class={metricsStyles.pageContent}>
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
      </div>
    </div>

    <SidebarProvider
      open={Boolean(presenter.selectedWorkItem)}
      onOpenChange={(open) => {
        if (!open) presenter.selectedWorkItem = null
      }}
      style="--sidebar-width: 28rem;"
      class="h-full min-h-0 w-auto"
    >
      <Sidebar
        collapsible="offcanvas"
        side="right"
        aria-label={presenter.selectedWorkItem
          ? `Work item ${presenter.selectedWorkItem.displayRef}`
          : 'Work item detail'}
        class="absolute inset-y-0 h-full bg-card"
      >
        <WorkItemDetailDrawer
          item={presenter.selectedWorkItem}
          {owner}
          {fromDate}
          {toDate}
          granularity={metrics.granularity}
          onClose={() => (presenter.selectedWorkItem = null)}
        />
      </Sidebar>
    </SidebarProvider>
  </div>

  <!-- Docked Bottom Legend Toolbar (stays pinned while scrolling charts) -->
  {#if presenter.effectiveSeriesMode === 'children' && presenter.children.length > 0}
    <div class={`${metricsStyles.bottomToolbar} justify-end`} aria-label="Series legend">
      <div class="flex flex-wrap items-center justify-end gap-1 font-mono text-[10px]">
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
            {:else}
              <span class="inline-block size-2 rounded-full" style={`background: ${child.color}`}
              ></span>
            {/if}
            <span class="text-foreground">{child.label}</span>
            <span class="text-muted-foreground">({child.runs})</span>
          </button>
        {/each}
      </div>
    </div>
  {/if}
</div>
