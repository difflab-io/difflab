<!-- Composes the three work-item scatter/distribution charts backed by `MetricsWorkChartsPresenter`. -->
<script lang="ts">
  import type { SliceDimension, WorkItem, WorkItemsSummary } from '$lib/metrics/view-models.js'
  import { MetricsWorkChartsPresenter } from '$lib/metrics/presenter.svelte.js'
  import { ChurnCostBandsChart, RoiQuadrantChart, WorkItemSpendStripChart } from './charts/index.js'

  type Props = {
    summary: WorkItemsSummary
    sliceBy?: SliceDimension
    hoveredSeries?: string | null
    onHoverSeries?: (key: string | null) => void
    onSelectItem: (item: WorkItem) => void
  }

  let {
    summary,
    sliceBy = 'off',
    hoveredSeries = null,
    onHoverSeries,
    onSelectItem,
  }: Props = $props()

  const presenter = new MetricsWorkChartsPresenter(() => ({
    summary,
    sliceBy,
    hoveredSeries,
    onHoverSeries,
  }))
</script>

{#if presenter.workItems.length > 0}
  <WorkItemSpendStripChart {presenter} {onSelectItem} />

  <div class="grid grid-cols-1 gap-5 lg:grid-cols-2">
    <RoiQuadrantChart {presenter} {onSelectItem} />
    <ChurnCostBandsChart {presenter} {onSelectItem} />
  </div>
{/if}
