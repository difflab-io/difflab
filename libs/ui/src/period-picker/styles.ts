// Constants -------------------------------------------------------------------
/** Tailwind class slots for `PeriodPicker`. */
export const periodPickerStyles = {
  trigger:
    'inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-md border border-border bg-background px-2 font-mono text-[11px] text-foreground transition-colors hover:bg-accent/50',
  popover:
    'z-50 w-64 overflow-hidden rounded-lg border border-border/80 bg-popover/95 p-0 text-popover-foreground shadow-xl backdrop-blur-md outline-none',
  tabsList: 'grid grid-cols-4 border-b border-border/60 bg-muted/20 px-1 pt-0.5',
  tabTrigger:
    'cursor-pointer border-b-2 border-transparent px-2 py-1.5 text-center font-mono text-[10px] font-medium text-muted-foreground transition-colors hover:text-foreground data-[selected]:border-foreground data-[selected]:text-foreground',
  listWrap: 'max-h-56 overflow-y-auto p-1',
  option:
    'flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left font-mono text-[11px] text-foreground transition-colors hover:bg-accent/60',
  optionActive:
    'flex w-full cursor-pointer items-center justify-between gap-2 rounded-md bg-accent/80 px-2.5 py-1.5 text-left font-mono text-[11px] font-medium text-foreground',
  optionHint: 'text-[10px] text-muted-foreground',
} as const
