import { cva } from 'class-variance-authority'

// Constants -------------------------------------------------------------------
/** Outer full-height split container for `Inbox`. */
export const inboxContainerClass =
  '-m-6 flex min-h-[calc(100vh-3.5rem)] flex-col bg-background lg:flex-row'

/** Left inbox list rail matching the Difflab v0 PRD split layout. */
export const inboxListPaneClass =
  'flex w-full shrink-0 flex-col gap-3 border-b border-border bg-background p-4 lg:w-64 lg:border-r lg:border-b-0'

/** Right detail canvas alongside the inbox list rail. */
export const inboxDetailPaneClass = 'min-w-0 flex-1 overflow-y-auto bg-muted/20 p-6'

/** Selectable row styling inside an `Inbox` group. */
export const inboxRowVariants = cva('block rounded-md px-2.5 py-2 text-sm transition-colors', {
  variants: {
    selected: {
      true: 'bg-muted font-medium text-foreground',
      false: 'text-foreground/85 hover:bg-muted/60 hover:text-foreground',
    },
  },
  defaultVariants: {
    selected: false,
  },
})

/** File tab button styling inside an inbox detail header. */
export const inboxFileTabVariants = cva(
  'border-b-2 px-3 py-1.5 font-mono text-xs transition-colors',
  {
    variants: {
      active: {
        true: 'border-foreground font-medium text-foreground',
        false: 'border-transparent text-muted-foreground hover:text-foreground',
      },
    },
    defaultVariants: {
      active: false,
    },
  },
)
