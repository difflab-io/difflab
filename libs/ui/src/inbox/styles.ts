import { cva } from 'class-variance-authority'

// Constants -------------------------------------------------------------------
/** Grouped styles for `Inbox` split layout, toolbar, rows, and editor tabs. */
export const inboxStyles = {
  container: 'flex h-full min-h-0 flex-row overflow-hidden bg-background',
  listPane:
    'relative flex h-full min-h-0 shrink-0 flex-col overflow-hidden bg-sidebar text-sidebar-foreground',
  toolbar:
    'flex h-8 shrink-0 items-center justify-between gap-1.5 border-b border-border bg-sidebar px-2',
  detailColumn: 'flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background',
  detailPane: 'min-h-0 flex-1 overflow-y-auto bg-background px-8 py-6',
  row: cva(
    'block w-full border-b border-border/50 border-l-2 px-3 py-2 text-xs transition-colors',
    {
      variants: {
        selected: {
          true: 'border-l-primary bg-accent/70 font-medium text-foreground',
          false:
            'border-l-transparent text-sidebar-foreground/85 hover:bg-muted/60 hover:text-foreground',
        },
      },
      defaultVariants: {
        selected: false,
      },
    },
  ),
  filterPill: cva(
    'inline-flex items-center rounded-sm px-1.5 py-0.5 text-[11px] font-medium transition-colors',
    {
      variants: {
        active: {
          true: 'bg-accent text-accent-foreground',
          false: 'text-muted-foreground hover:bg-muted/70 hover:text-foreground',
        },
      },
      defaultVariants: {
        active: false,
      },
    },
  ),
  fileTab: cva(
    'inline-flex h-full cursor-pointer items-center gap-1.5 px-3 font-mono text-[11px] whitespace-nowrap transition-colors shrink-0',
    {
      variants: {
        active: {
          true: 'bg-background font-medium text-foreground',
          false: 'bg-transparent text-muted-foreground hover:bg-muted/40 hover:text-foreground',
        },
      },
      defaultVariants: {
        active: false,
      },
    },
  ),
}
