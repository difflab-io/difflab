// API -------------------------------------------------------------------------
/** Component-scoped styles for the non-blocking pane-overlay `PaneDrawer` primitive. */
export const paneDrawerStyles = {
  host: 'relative flex min-h-0 flex-1 overflow-hidden',
  content: 'min-h-0 min-w-0 flex-1 overflow-auto',
  drawer:
    'absolute inset-y-0 right-0 z-20 flex w-full max-w-md flex-col border-l border-border bg-card shadow-2xl',
} as const
