// API -------------------------------------------------------------------------
/** Component-scoped styles for the Difflab Sandboxes two-tab views (`Active` and `Sandbox Config`). */
export const sandboxesStyles = {
  segmented: 'inline-flex items-center rounded-md border border-border/70 bg-muted/40 p-0.5',
  segmentedItem:
    'cursor-pointer rounded px-2 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground',
  segmentedItemActive:
    'cursor-pointer rounded bg-background px-2 py-0.5 text-[11px] font-semibold text-foreground shadow-xs',
  page: 'mx-auto flex w-full max-w-5xl flex-col gap-6 p-6',
  headerRow: 'flex flex-wrap items-center justify-between gap-3',
  card: 'flex flex-col gap-4 p-5',
  machineItem: 'flex flex-col gap-3 rounded-lg border border-border/70 bg-muted/20 p-4',
  machineHeader: 'flex flex-wrap items-center justify-between gap-2',
  flowList: 'flex flex-col gap-2 border-t border-border/60 pt-3',
  flowRow:
    'flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 bg-background px-3 py-2 text-xs',
  codeBox: 'overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-xs',
  textarea:
    'min-h-40 w-full rounded-md border bg-background p-3 font-mono text-xs leading-relaxed focus:outline-none focus:ring-2 focus:ring-ring',
  input:
    'h-8 rounded-md border border-border bg-background px-2.5 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-ring',
  select:
    'h-8 rounded-md border border-border bg-background px-2 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-ring',
  statusOnline: 'bg-emerald-500/15 text-emerald-700 border-emerald-500/30 dark:text-emerald-400',
  statusBusy: 'bg-sky-500/15 text-sky-700 border-sky-500/30 dark:text-sky-400',
  statusWarn: 'bg-amber-500/15 text-amber-700 border-amber-500/30 dark:text-amber-400',
  statusMuted: 'bg-muted text-muted-foreground border-border',
} as const
