import { cva } from 'class-variance-authority'

// Constants -------------------------------------------------------------------
/** Outer full-height split container for `Inbox` (list + content + optional right widget dock). */
export const inboxContainerClass = 'flex h-full min-h-0 flex-row overflow-hidden bg-background'

/** Left inbox list rail with full-bleed Outlook-style list rows. */
export const inboxListPaneClass =
  'flex h-full w-72 shrink-0 flex-col overflow-hidden border-r border-border bg-background'

/** Shared 40px toolbar bar used at the top of both the list pane and the content pane. */
export const inboxToolbarClass =
  'flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border bg-card/50 px-3'

/** Right detail column containing the content toolbar and independently scrollable body. */
export const inboxDetailColumnClass =
  'flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-muted/20'

/** Independently scrollable content body inside the detail column. */
export const inboxDetailPaneClass = 'min-h-0 flex-1 overflow-y-auto p-6'

/** Full-bleed Outlook-style selectable row inside an `Inbox` list. */
export const inboxRowVariants = cva(
  'block w-full border-b border-border/60 border-l-2 px-3.5 py-2.5 text-sm transition-colors',
  {
    variants: {
      selected: {
        true: 'border-l-primary bg-accent/70 font-medium text-foreground',
        false: 'border-l-transparent text-foreground/85 hover:bg-muted/60 hover:text-foreground',
      },
    },
    defaultVariants: {
      selected: false,
    },
  },
)

/** Filter pill styling inside the inbox list toolbar (`All` / `Active`). */
export const inboxFilterPillVariants = cva(
  'inline-flex items-center rounded px-2 py-0.5 text-xs font-medium transition-colors',
  {
    variants: {
      active: {
        true: 'bg-accent text-accent-foreground',
        false: 'text-muted-foreground hover:bg-muted hover:text-foreground',
      },
    },
    defaultVariants: {
      active: false,
    },
  },
)

/** File tab button styling inside the inbox content toolbar. */
export const inboxFileTabVariants = cva(
  'inline-flex h-10 items-center gap-1.5 border-b-2 px-3 font-mono text-xs transition-colors shrink-0',
  {
    variants: {
      active: {
        true: 'border-primary bg-background font-medium text-foreground',
        false: 'border-transparent text-muted-foreground hover:bg-muted/40 hover:text-foreground',
      },
    },
    defaultVariants: {
      active: false,
    },
  },
)
