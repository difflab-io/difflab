import { cva } from 'class-variance-authority'

// Constants -------------------------------------------------------------------
/** Grouped styles for `AppShell` chrome and navigation rail. */
export const appShellStyles = {
  railLink: cva(
    'flex items-center justify-center rounded-md px-2.5 py-2 text-xs font-medium transition-colors',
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
  ),
  topBar:
    'relative flex h-9 shrink-0 items-center justify-between border-b border-border bg-sidebar px-3 text-xs text-sidebar-foreground select-none',
  iconRail: 'flex w-20 shrink-0 flex-col gap-1 border-r border-border bg-card/50 p-2',
}
