import { cva } from 'class-variance-authority'

// Constants -------------------------------------------------------------------
/** Grouped styles for `ArtifactView` list items, author filters, and markdown body. */
export const artifactViewStyles = {
  item: cva('block rounded-md border px-3 py-2 text-left text-xs transition-colors', {
    variants: {
      selected: {
        true: 'border-primary/40 bg-accent text-accent-foreground',
        false: 'border-transparent text-foreground hover:bg-muted',
      },
    },
    defaultVariants: {
      selected: false,
    },
  }),
  filterPill: cva('rounded-md px-2.5 py-1 text-xs font-medium transition-colors', {
    variants: {
      active: {
        true: 'bg-primary text-primary-foreground',
        false: 'bg-muted text-muted-foreground hover:text-foreground',
      },
    },
    defaultVariants: {
      active: false,
    },
  }),
  markdownBody:
    'prose prose-sm max-w-none text-foreground [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-muted [&_pre]:p-3 [&_code]:font-mono',
}
