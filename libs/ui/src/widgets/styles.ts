import { cva } from 'class-variance-authority'

// Constants -------------------------------------------------------------------
/** Outer container for the collapsible right widget dock. */
export const widgetDockContainerClass =
  'relative flex h-full min-h-0 shrink-0 flex-col overflow-hidden bg-sidebar text-sidebar-foreground'

/** Header bar for the right widget pane, matching toolbar height and LGTM pane header density. */
export const widgetHeaderClass =
  'flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border bg-sidebar px-3'

/** Widget switcher pill variants inside the right widget pane header. */
export const widgetSwitcherVariants = cva(
  'inline-flex items-center gap-1.5 rounded px-2 py-1 text-[11px] font-medium transition-colors',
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
)

/** Interactive row styling for LGTM-style file explorer tree items. */
export const explorerRowVariants = cva(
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
)
