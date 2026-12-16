// API -------------------------------------------------------------------------
/** Component-scoped dense IDE-like styles for the Difflab Metrics dashboard. */
export const metricsStyles = {
  page: 'flex h-full min-h-0 flex-col overflow-hidden bg-background text-xs',
  secondaryToolbar:
    'flex min-h-9 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-sidebar px-4 py-1 text-sidebar-foreground',
  bottomToolbar:
    'flex min-h-8 shrink-0 flex-wrap items-center gap-2 border-t border-border bg-sidebar px-4 py-1 text-sidebar-foreground',
  scrollCanvas: 'min-h-0 flex-1 overflow-y-auto p-6',
  pageContent: 'flex flex-col gap-7 pb-8',
  topbarControls: 'flex flex-wrap items-center gap-1.5',
  segmented: 'inline-flex items-center rounded-md border border-border/70 bg-muted/40 p-0.5',
  segmentedItem:
    'cursor-pointer rounded px-2 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground',
  segmentedItemActive:
    'cursor-pointer rounded bg-background px-2 py-0.5 text-[11px] font-semibold text-foreground shadow-xs',
  tabsTrack: 'inline-flex items-center rounded-md border border-border/70 bg-muted/40 p-0.5',
  tabsList:
    'inline-flex items-center gap-0 rounded-sm p-0 [&_[data-part=indicator]]:rounded-sm [&_[data-part=indicator]]:bg-background [&_[data-part=indicator]]:shadow-xs',
  tabTrigger:
    'h-5 sm:h-5 cursor-pointer rounded-sm border-0 px-2 text-[11px] font-medium text-muted-foreground hover:text-foreground aria-selected:font-semibold aria-selected:text-foreground [&_svg]:size-3',
  dateInput:
    'h-6 rounded-md border border-border bg-background px-1.5 font-mono text-[11px] text-foreground dark:[color-scheme:dark]',
  searchInput:
    'h-6 w-44 rounded-md border border-border bg-background px-2 font-mono text-[11px] text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring',
  selectTrigger:
    'inline-flex h-6 w-auto min-w-0 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-border bg-background px-2 font-mono text-[11px] text-foreground shadow-none hover:bg-accent hover:text-accent-foreground',
  filterChip:
    'inline-flex items-center gap-1 rounded border border-border bg-muted/60 px-1.5 py-0.5 font-mono text-[10px] text-foreground',
  exportLink:
    'inline-flex h-6 items-center gap-1 rounded-md border border-border bg-background px-2 text-[11px] font-medium text-foreground transition-colors hover:bg-accent hover:text-accent-foreground',
  kpiGrid: 'grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6',
  kpiCard:
    'flex flex-col justify-between gap-1 rounded-xl border border-border/60 bg-card/60 px-4 py-3 min-h-[82px]',
  kpiTop: 'flex items-center justify-between gap-1',
  kpiLabel: 'text-[10px] font-semibold uppercase tracking-wider text-muted-foreground',
  kpiValueRow: 'flex items-baseline justify-between gap-1.5',
  kpiValue: 'font-mono text-xl font-semibold leading-none tabular-nums text-foreground',
  kpiValuePos:
    'font-mono text-xl font-semibold leading-none tabular-nums text-emerald-600 dark:text-emerald-400',
  kpiValueNeg:
    'font-mono text-xl font-semibold leading-none tabular-nums text-rose-600 dark:text-rose-400',
  kpiValueWarn:
    'font-mono text-xl font-semibold leading-none tabular-nums text-amber-600 dark:text-amber-400',
  kpiValueAccent:
    'font-mono text-xl font-semibold leading-none tabular-nums text-violet-600 dark:text-violet-400',
  kpiValueSky:
    'font-mono text-xl font-semibold leading-none tabular-nums text-sky-600 dark:text-sky-400',
  kpiMeta: 'font-mono text-[11px] text-muted-foreground tabular-nums truncate',
  deltaPos:
    'inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums bg-emerald-500/10 text-emerald-600/90 opacity-75 transition-opacity group-hover:opacity-100 dark:text-emerald-400/90',
  deltaNeg:
    'inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums bg-rose-500/10 text-rose-600/90 opacity-75 transition-opacity group-hover:opacity-100 dark:text-rose-400/90',
  deltaNeutral:
    'inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums bg-muted/70 text-muted-foreground opacity-75 transition-opacity group-hover:opacity-100',
  diffAdd: 'font-mono font-semibold tabular-nums text-emerald-600 dark:text-emerald-400',
  diffDel: 'font-mono font-semibold tabular-nums text-rose-600 dark:text-rose-400',
  diffBlocks: 'inline-flex items-center gap-0.5 align-middle',
  diffBlockAdd: 'inline-block size-1.5 rounded-[1px] bg-emerald-500',
  diffBlockDel: 'inline-block size-1.5 rounded-[1px] bg-rose-500',
  diffBlockMuted: 'inline-block size-1.5 rounded-[1px] bg-muted-foreground/25',
  chartsGrid: 'grid grid-cols-1 gap-5 lg:grid-cols-2',
  chartCard: 'group flex flex-col rounded-xl border border-border/60 bg-card/60 overflow-hidden',
  chartCardPadded:
    'group flex flex-col gap-4 rounded-xl border border-border/60 bg-card/60 p-5 overflow-hidden',
  chartHeader: 'flex h-10 shrink-0 items-center justify-between gap-2 px-5 pt-3',
  chartHeroHeader: 'flex min-h-11 flex-wrap items-start justify-between gap-2',
  chartTitle: 'text-xs font-medium tracking-tight text-muted-foreground',
  chartSub: 'font-mono text-[11px] tabular-nums text-muted-foreground',
  chartAnnotation: 'font-mono text-[10px] italic text-muted-foreground/60',
  chartBody: 'relative px-4 pb-4 pt-1',
  legendRow:
    'flex flex-wrap items-center gap-2 px-5 pb-3 font-mono text-[10px] text-muted-foreground',
  legendChip:
    'inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-0.5 transition-opacity hover:bg-muted/60',
  funnelGrid: 'grid grid-cols-1 gap-4 lg:grid-cols-3',
  panel: 'rounded-xl border border-border/60 bg-card/60 overflow-hidden',
  panelHeader:
    'flex items-center justify-between gap-2 border-b border-border/60 bg-muted/20 px-4 py-2.5',
  panelTitle: 'text-[11px] font-semibold uppercase tracking-wider text-foreground',
  panelBody: 'p-4',
  tableWrap: 'overflow-x-auto',
  table: 'w-full border-collapse text-left font-mono text-[11px] tabular-nums',
  th: 'border-b border-border/60 bg-muted/20 px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground select-none',
  thSortable:
    'cursor-pointer border-b border-border/60 bg-muted/20 px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground select-none hover:text-foreground',
  td: 'border-b border-border/40 px-3 py-2 text-foreground',
  tdMuted: 'border-b border-border/40 px-3 py-2 text-muted-foreground',
  emptyState:
    'flex flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-border py-12 text-center text-muted-foreground',
} as const
