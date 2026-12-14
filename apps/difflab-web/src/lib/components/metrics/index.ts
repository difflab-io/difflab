// API -------------------------------------------------------------------------
export { default as AnalyticSliceSelect } from './AnalyticSliceSelect.svelte'
export { default as MetricsDashboard } from './MetricsDashboard.svelte'
export { default as MetricsOverviewCharts } from './MetricsOverviewCharts.svelte'
export { default as MetricsTabLayout } from './MetricsTabLayout.svelte'
export { default as MetricsTopbarControls } from './MetricsTopbarControls.svelte'
export { default as MetricsWorkTab } from './MetricsWorkTab.svelte'
export {
  extractRunHarness,
  extractRunModels,
  hydrateIdentityCatalog,
  pinnedHarnessColor,
  resolveAgentMeta,
  resolveHarnessMeta,
  resolveModelBrandColor,
  type CatalogBadgeMeta,
  type RunIdentitySource,
} from './identity.js'
export * from './presenter.svelte.js'
export { metricsStyles } from './styles.js'
export * from './view-models/index.js'
