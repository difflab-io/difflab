import { cva } from 'class-variance-authority'

// Constants -------------------------------------------------------------------
/** Grouped styles for right-hand widget dock and file explorer tree. */
export const widgetStyles = {
  dockContainer:
    'relative flex h-full min-h-0 shrink-0 flex-col overflow-hidden bg-sidebar text-sidebar-foreground',
  header:
    'flex h-8 shrink-0 items-center justify-between gap-2 border-b border-border bg-sidebar px-2.5',
  switcher: cva('inline-flex size-6 items-center justify-center rounded-sm transition-colors', {
    variants: {
      active: {
        true: 'bg-accent text-accent-foreground',
        false: 'text-muted-foreground hover:bg-muted/70 hover:text-foreground',
      },
    },
    defaultVariants: {
      active: false,
    },
  }),
  explorerRow: cva(
    'flex w-full items-center gap-1.5 py-1 pr-2 text-left text-xs transition-colors select-none',
    {
      variants: {
        selected: {
          true: 'bg-accent font-medium text-accent-foreground',
          false: 'text-sidebar-foreground hover:bg-muted/60',
        },
      },
      defaultVariants: {
        selected: false,
      },
    },
  ),
}
