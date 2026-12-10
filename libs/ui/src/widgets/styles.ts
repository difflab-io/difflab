import { cva } from 'class-variance-authority'

// Constants -------------------------------------------------------------------
/** Grouped styles for right-hand widget dock and file explorer tree. */
export const widgetStyles = {
  dockContainer:
    'relative flex h-full min-h-0 shrink-0 flex-col overflow-hidden bg-sidebar text-sidebar-foreground',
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
