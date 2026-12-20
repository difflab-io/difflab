// API -------------------------------------------------------------------------
/** Component-scoped styles for the Difflab Webhooks feature views. */
export const webhooksStyles = {
  page: 'mx-auto flex w-full max-w-5xl flex-col gap-6 p-6',
  headerRow: 'flex flex-wrap items-center justify-between gap-3',
  card: 'flex flex-col gap-4 p-5',
  listenerItem: 'flex flex-col gap-3 rounded-lg border border-border/70 bg-muted/20 p-4',
  listenerHeader: 'flex flex-wrap items-center justify-between gap-2',
  deliveryRow:
    'flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 bg-background px-3 py-2 text-xs',
  select:
    'h-8 rounded-md border border-border bg-background px-2 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-ring',
  statusVerified: 'bg-emerald-500/15 text-emerald-700 border-emerald-500/30 dark:text-emerald-400',
  statusPending: 'bg-amber-500/15 text-amber-700 border-amber-500/30 dark:text-amber-400',
} as const
