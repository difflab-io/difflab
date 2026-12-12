// API -------------------------------------------------------------------------
/** Component-scoped dense IDE-like styles for the Difflab Metrics dashboard. */
export const metricsStyles = {
  page: 'flex flex-col gap-3 text-xs',
  topbarControls: 'flex flex-wrap items-center gap-1.5',
  segmented: 'inline-flex items-center rounded-md border border-border bg-muted/40 p-0.5',
  segmentedItem:
    'cursor-pointer rounded px-2 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground',
  segmentedItemActive:
    'cursor-pointer rounded bg-background px-2 py-0.5 text-[11px] font-semibold text-foreground shadow-xs',
  dateInput:
    'h-6 rounded-md border border-border bg-background px-1.5 font-mono text-[11px] text-foreground dark:[color-scheme:dark]',
  searchInput:
    'h-6 w-44 rounded-md border border-border bg-background px-2 font-mono text-[11px] text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring',
  filterChip:
    'inline-flex items-center gap-1 rounded border border-border bg-muted/60 px-1.5 py-0.5 font-mono text-[10px] text-foreground',
  exportLink:
    'inline-flex h-6 items-center gap-1 rounded-md border border-border bg-background px-2 text-[11px] font-medium text-foreground transition-colors hover:bg-accent hover:text-accent-foreground',
  kpiGrid: 'grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6',
  kpiCard:
    'flex flex-col justify-between gap-1 rounded-md border border-border bg-card px-3 py-2 min-h-[82px]',
  kpiTop: 'flex items-center justify-between gap-1',
  kpiLabel: 'text-[10px] font-semibold uppercase tracking-wider text-muted-foreground',
  kpiValueRow: 'flex items-baseline justify-between gap-1.5',
  kpiValue: 'font-mono text-lg font-semibold leading-tight tabular-nums text-foreground',
  kpiValuePos:
    'font-mono text-lg font-semibold leading-tight tabular-nums text-emerald-600 dark:text-emerald-400',
  kpiValueNeg:
    'font-mono text-lg font-semibold leading-tight tabular-nums text-rose-600 dark:text-rose-400',
  kpiValueWarn:
    'font-mono text-lg font-semibold leading-tight tabular-nums text-amber-600 dark:text-amber-400',
  kpiValueAccent:
    'font-mono text-lg font-semibold leading-tight tabular-nums text-violet-600 dark:text-violet-400',
  kpiValueSky:
    'font-mono text-lg font-semibold leading-tight tabular-nums text-sky-600 dark:text-sky-400',
  kpiMeta: 'font-mono text-[10px] text-muted-foreground tabular-nums truncate',
  deltaPos:
    'inline-flex items-center gap-0.5 rounded px-1 py-0.5 font-mono text-[10px] font-medium tabular-nums bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
  deltaNeg:
    'inline-flex items-center gap-0.5 rounded px-1 py-0.5 font-mono text-[10px] font-medium tabular-nums bg-rose-500/15 text-rose-600 dark:text-rose-400',
  deltaNeutral:
    'inline-flex items-center gap-0.5 rounded px-1 py-0.5 font-mono text-[10px] font-medium tabular-nums bg-muted text-muted-foreground',
  diffAdd: 'font-mono font-semibold tabular-nums text-emerald-600 dark:text-emerald-400',
  diffDel: 'font-mono font-semibold tabular-nums text-rose-600 dark:text-rose-400',
  diffBlocks: 'inline-flex items-center gap-0.5 align-middle',
  diffBlockAdd: 'inline-block size-1.5 rounded-[1px] bg-emerald-500',
  diffBlockDel: 'inline-block size-1.5 rounded-[1px] bg-rose-500',
  diffBlockMuted: 'inline-block size-1.5 rounded-[1px] bg-muted-foreground/25',
  chartsGrid: 'grid grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-3',
  chartCard: 'flex flex-col rounded-md border border-border bg-card overflow-hidden',
  chartHeader: 'flex h-9 shrink-0 items-center justify-between gap-2 px-3 pt-1.5',
  chartTitle: 'text-[11px] font-semibold tracking-tight text-foreground',
  chartSub: 'font-mono text-[10px] text-muted-foreground',
  chartBody: 'relative px-2 pb-2 pt-0.5',
  legendRow:
    'flex flex-wrap items-center gap-2 px-3 pb-2 font-mono text-[10px] text-muted-foreground',
  legendChip:
    'inline-flex cursor-pointer items-center gap-1 rounded px-1 py-0.5 transition-opacity hover:bg-muted/60',
  funnelGrid: 'grid grid-cols-1 gap-2 lg:grid-cols-3',
  panel: 'rounded-md border border-border bg-card overflow-hidden',
  panelHeader:
    'flex items-center justify-between gap-2 border-b border-border bg-muted/30 px-3 py-1.5',
  panelTitle: 'text-[11px] font-semibold uppercase tracking-wider text-foreground',
  panelBody: 'p-3',
  tableWrap: 'overflow-x-auto',
  table: 'w-full border-collapse text-left font-mono text-[11px] tabular-nums',
  th: 'border-b border-border bg-muted/30 px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground select-none',
  thSortable:
    'cursor-pointer border-b border-border bg-muted/30 px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground select-none hover:text-foreground',
  td: 'border-b border-border/60 px-2.5 py-1.5 text-foreground',
  tdMuted: 'border-b border-border/60 px-2.5 py-1.5 text-muted-foreground',
  emptyState:
    'flex flex-col items-center justify-center gap-1 rounded-md border border-dashed border-border py-10 text-center text-muted-foreground',
} as const
