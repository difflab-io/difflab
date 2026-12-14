# Metrics

## Overview

The Metrics feature renders Difflab's engineering and flow-automation analytics dashboard at `/[owner]/metrics/{analytics,data}` and `/[owner]/[workspace]/metrics/{analytics,data}` (with `/metrics` redirecting to `/metrics/analytics`, or `/metrics/data` when legacy `?tab=data` is passed). It combines an `Analytics` subroute (six TanStack Charts hero trend cards, work-item cost/ROI/churn charts, cross-slice efficiency quadrant, model spend donuts + paginated table, and slice breakdown table) with a `Data` subroute (searchable, sortable work-item ledger and slide-out detail drawer).

## Design

### Layout

```text
+-----------------------------------------------------------------------+
| AppShell Topbar   [ Analytics | Data ]               [Read-only/Mode] |
+-----------------------------------------------------------------------+
| [Slice v] [W|M|Y]                  [Owner/Harness/Model v] [Date] [↓] |
+---------------------------------------------------+-------------------+
| Scrollable Analytics Canvas / Data Table          | Offcanvas Right   |
|  - 2x3 Hero Charts (Flows, PRs, Spend, Labor,     | Sidebar           |
|    LOC, Defect Rate)                              | (WorkItemDetail   |
|  - Work-Item Spend Strip, ROI Quadrant, Churn     |  Drawer)          |
|  - Efficiency Quadrant, Model Spend, Breakdown    |                   |
+---------------------------------------------------+-------------------+
| Docked Bottom Series Legend (when sliced)                             |
+-----------------------------------------------------------------------+
```

### Behavior

- **Default:** Loads the active date window and granularity (`week | month | year`) once in `+layout.server.ts`, redirecting `/metrics` to `/metrics/analytics` (or `/metrics/data` for legacy `?tab=data|history|work`) with `slice=off` unless specified in the URL.
- **Interaction:** Hovering any bucket, chart series, legend chip, or breakdown row cross-highlights linked charts; clicking a slice drills down via URL navigation; clicking a work item opens the right offcanvas detail drawer.
- **Loading, empty, and error:** Renders an explicit empty state when `metrics` is `null` or contains zero matching runs; missing PR/token telemetry renders `—` without fabricating values.
- **Accessibility:** All charts render via `@tanstack/charts/svelte` with ARIA labels, pointer and keyboard focus, and tabular equivalents (`ModelSpendTable`, `SliceBreakdownTable`, and the `Data` tab).

## Implementation

### Public API

#### Top-Level Components (`src/lib/components/metrics/index.ts`)

| Export | Props / Purpose |
| :-- | :-- |
| `MetricsDashboard` | `{ metrics: MetricsApiPayload \| null, owner, workspaceKey?, repoFilter?, activeTab: 'analytics' \| 'data', fromDate, toDate, ownerType?, executorType?, mine?, harness?, model?, initialSlice?, initialWorkKey? }` |
| `MetricsTopbarControls` | `{ basePath, repoFilter?, tab: 'analytics' \| 'data', granularity: 'week' \| 'month' \| 'year', from, to, ownerType?, executorType?, mine?, harness?, model? }` |
| `metricsStyles` | Component-scoped Tailwind style token map (`page`, `secondaryToolbar`, `bottomToolbar`, `chartsGrid`, `chartCardPadded`, `table`, etc.) |

#### Layout & Chart Components (`src/lib/components/metrics/` and `charts/index.ts`)

| Component | Props |
| :-- | :-- |
| `MetricsTabLayout` | `{ toolbarLeft?, toolbarRight?, subToolbar?, flushBody?, children, sidebar?, sidebarOpen?, sidebarLabel?, onSidebarOpenChange?, footer?, footerLabel?, footerClass? }` |
| `AnalyticSliceSelect` | `{ items: ReadonlyArray<{ value: SliceDimension; label: string }>, value: SliceDimension, onChange: (value: SliceDimension) => void }` |
| `FlowsOverTimeChart`, `PrsMergedChart`, `SpendTokensChart`, `LaborSavedChart`, `LocChangedChart`, `DefectRateChart`, `EfficiencyScatterChart`, `SliceBreakdownTable` | `{ presenter: MetricsAnalyticsPresenter }` |
| `WorkItemsCharts` | `{ summary: WorkItemsSummary, sliceBy?: SliceDimension, hoveredSeries?: string \| null, onHoverSeries?: (key: string \| null) => void, onSelectItem: (item: WorkItem) => void }` |
| `WorkItemSpendStripChart`, `RoiQuadrantChart`, `ChurnCostBandsChart` | `{ presenter: MetricsWorkChartsPresenter, onSelectItem: (item: WorkItem) => void }` |
| `ModelSpendPanel` | `{ runs: readonly EnrichedFlowRun[], sliceBy?: SliceDimension, onSelectSlice?: (sliceKey: string) => void }` |
| `ModelSpendTable` | `{ rows: readonly ModelSpendRow[], hoveredModel?: string \| null, onHoverModel?: (model: string \| null) => void, pageSize?: number }` |
| `WorkItemDetailDrawer` | `{ item: WorkItem \| null, owner, fromDate, toDate, granularity, onClose: () => void }` |
| `CatalogBadgeIcon` | `{ kind: 'harness' \| 'agent' \| 'model', slug: string, size?: number, color?: string \| null }` |

#### Presenter Public API (`src/lib/components/metrics/presenter.svelte.ts`)

```ts
export class MetricsAnalyticsPresenter {
  // Reactive UI state
  showFormula: boolean
  sliceBy: SliceDimension
  costUnit: 'usd' | 'tokens'
  laborUnit: 'hours' | 'usd'
  scatterPreset: 'spend_prs' | 'loc_defect'
  hoveredSeries: string | null
  hoveredBucketIdx: number | null
  sortCol: SliceBreakdownSortColumn
  sortDir: 'desc' | 'asc'
  selectedWorkItem: WorkItem | null

  constructor(getSource: () => MetricsAnalyticsSource)
  syncSliceValidity(): void
  toggleSort(col: SliceBreakdownSortColumn): void
  bubbleR(locChurn: number): number
  defectBucketBars(bucketStart: string): DefectBarItem[]
  seriesOpacity(key: string): number
  childHref(child: ChildSeriesSummary): string | null
  buildGranularityUrl(granularity: 'week' | 'month' | 'year'): string
  buildAggregateCsvHref(): string
}

export class MetricsWorkChartsPresenter {
  roiLocMode: 'net' | 'churn'
  hoveredItem: WorkItem | null
  selectedBand: WorkItemChurnBand | null

  constructor(getSource: () => WorkChartsSource)
  sliceKeyForItem(item: WorkItem): string | null
  itemColor(item: WorkItem, fallbackRetry?: boolean): string
  itemDimmed(item: WorkItem): boolean
  handleEnter(item: WorkItem): void
  handleLeave(): void
  roiLocVal(item: WorkItem): number
  roiRadius(runCount: number): number
  churnRadius(locChurn: number): number
  hashJitter(key: string, span: number): number
}

export class MetricsDataPresenter {
  groupBy: WorkItemGroupBy
  searchQuery: string
  statusFilter: WorkTabStatusFilter
  sortCol: WorkTabSortColumn
  sortDir: 'desc' | 'asc'
  selectedWorkKey: string | null

  constructor(getSource: () => MetricsDataSource)
  toggleGroup(key: string): void
  toggleSort(col: WorkTabSortColumn): void
  clearFilters(): void
  buildFilteredCsv(): string
}
```

#### Public View Models & Identity Helpers (`src/lib/components/metrics/view-models/index.ts` & `identity.ts`)

- **View Model Contracts (`defineViewModel`):** `EnrichedFlowRunViewModel`, `FlowYieldViewModel`, `StepDropoffViewModel`, `ChildSeriesViewModel`, `ModelSpendViewModel`, `WorkItemViewModel`.
- **Core Types:** `SliceDimension`, `MetricDelta`, `DiffBlocks`, `ChildBucketCounters`, `ChildSeriesSummary`, `FormulaInputs`, `RunOutcomeKind`, `EnrichedFlowRun`, `FlowYieldSummary`, `StepSurvivalPoint`, `FlowStepDropoffSeries`, `ModelSpendRow`, `WorkItemChainStep`, `WorkItemGroupBy`, `WorkItemChurnBand`, `WorkItem`, `WorkItemsSummary`, `FlowCostShareRow`, `DefectBarItem`, `CatalogBadgeMeta`, `RunIdentitySource`.
- **Builders:** `enrichFlowRuns`, `buildChildSeries`, `buildFlowYieldSummaries`, `buildStepDropoffSeries`, `buildModelSpendBreakdown`, `buildWorkItems`, `bucketLaborSaved`, `computePeriodDelta`, `computeDiffBlocks`, `buildFlowCostBreakdown`, `buildWorkItemModelRows`, `buildWorkItemMarkdownSummary`, `buildWorkItemRunsCsv`.
- **Identity & Palette:** `hydrateIdentityCatalog`, `normalizeHarnessName`, `formatHarnessLabel`, `pinnedHarnessColor`, `resolveHarnessMeta`, `resolveAgentMeta`, `resolveModelBrandColor`, `extractRunHarness`, `extractRunModels`, `shortModelName`, `colorForSeriesKey`, `CATEGORICAL_COLORS`, `SEMANTIC_COLORS`, `OTHER_SERIES_COLOR`.

### State and Data Flow

Shared `+layout.server.ts` loaders invoke `loadScopedMetricsPayload` (`src/lib/server/metrics/loader.ts`) and return a `MetricsApiPayload` (buckets, totals, enriched runs, catalog snapshot, labor-saved formula) across `/metrics/analytics` and `/metrics/data` subroutes without remounting `AppShell`. `MetricsAnalyticsPresenter`, `MetricsWorkChartsPresenter`, and `MetricsDataPresenter` derive all filtered series, quadrant bounds, model spend rows, and work items reactively via Svelte 5 runes (`$state` / `$derived`), while route paths own the active tab (`analytics` vs `data`) and URL query parameters own filter state (`granularity`, `from`, `to`, `slice`, `ownerType`, `executorType`, `mine`, `harness`, `model`, `repoFilter`, `work`).

### Styling and Responsiveness

All charts share `DIFFLAB_CHART_THEME` (`src/lib/components/metrics/charts/tanstack-theme.ts`), which binds text, muted labels, and borders to CSS custom properties (`var(--foreground)`, `var(--muted-foreground)`, `var(--border)`) for instant dark/light parity without re-rendering. Cards collapse from 2 columns to 1 below `lg`, and the offcanvas detail sidebar overlays cleanly at `28rem`.

### Maintainer Notes

- Every chart must render through `@tanstack/charts/svelte` without bespoke `<svg>` chart markup.
- Keep `MetricsOverviewCharts` and `MetricsWorkTab` wrapped in single root containers so Svelte 5 tab switches tear down cleanly.
