// API -------------------------------------------------------------------------
/** Component-scoped dense IDE-like styles for the Difflab Metrics dashboard. */
export const metricsStyles = {
  page: 'flex flex-col gap-3 p-4 text-xs',
  headerBar: 'flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5',
  titleGroup: 'flex items-center gap-2',
  title: 'text-sm font-semibold tracking-tight text-foreground',
  controlsRow: 'flex flex-wrap items-center gap-1.5',
  segmented: 'inline-flex items-center rounded-md border border-border bg-muted/40 p-0.5',
  segmentedItem:
    'rounded px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground',
  segmentedItemActive:
    'rounded bg-background px-2 py-1 text-[11px] font-semibold text-foreground shadow-xs',
  dateInput:
    'h-7 rounded-md border border-border bg-background px-2 font-mono text-[11px] text-foreground',
  kpiGrid: 'grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6',
  kpiCard: 'flex flex-col gap-0.5 rounded-md border border-border bg-card px-3 py-2',
  kpiLabel: 'text-[10px] font-semibold uppercase tracking-wider text-muted-foreground',
  kpiValue: 'font-mono text-lg font-semibold tabular-nums text-foreground',
  kpiMeta: 'font-mono text-[11px] text-muted-foreground tabular-nums',
  funnelGrid: 'grid grid-cols-1 gap-2 lg:grid-cols-3',
  panel: 'rounded-md border border-border bg-card',
  panelHeader: 'flex items-center justify-between border-b border-border bg-muted/30 px-3 py-1.5',
  panelTitle: 'text-[11px] font-semibold uppercase tracking-wider text-foreground',
  panelBody: 'p-3',
  tableWrap: 'overflow-x-auto',
  table: 'w-full border-collapse text-left font-mono text-[11px] tabular-nums',
  th: 'border-b border-border bg-muted/30 px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground',
  td: 'border-b border-border/60 px-2.5 py-1.5 text-foreground',
  tdMuted: 'border-b border-border/60 px-2.5 py-1.5 text-muted-foreground',
  barTrack: 'h-1.5 w-full overflow-hidden rounded-full bg-muted',
  barFill: 'h-full rounded-full bg-primary',
  emptyState:
    'flex flex-col items-center justify-center gap-1 rounded-md border border-dashed border-border py-10 text-center text-muted-foreground',
} as const
