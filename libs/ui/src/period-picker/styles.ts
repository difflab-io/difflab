// Constants -------------------------------------------------------------------
/** Tailwind class slots for `PeriodPicker`. */
export const periodPickerStyles = {
  trigger:
    'inline-flex h-6 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md border border-border bg-background px-2 font-mono text-[11px] text-foreground transition-colors hover:bg-accent/50',
  popover:
    'z-50 w-64 overflow-hidden rounded-lg border border-border/80 bg-popover/95 p-0 text-popover-foreground shadow-xl backdrop-blur-md outline-none',
  tabsHeader: 'border-b border-border/60 p-1.5',
  tabsTrack: 'w-full rounded-md border border-border/70 bg-muted/40 p-0.5',
  tabsList:
    'grid w-full grid-cols-4 gap-0 rounded-sm p-0 [&_[data-part=indicator]]:rounded-sm [&_[data-part=indicator]]:bg-background [&_[data-part=indicator]]:shadow-xs',
  tabTrigger:
    'h-5 sm:h-5 cursor-pointer rounded-sm border-0 px-1.5 text-[11px] font-medium text-muted-foreground hover:text-foreground aria-selected:font-semibold aria-selected:text-foreground',
  listWrap: 'max-h-56 overflow-y-auto p-1',
  option:
    'flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left font-mono text-[11px] text-foreground transition-colors hover:bg-accent/60',
  optionActive:
    'flex w-full cursor-pointer items-center justify-between gap-2 rounded-md bg-accent/80 px-2.5 py-1.5 text-left font-mono text-[11px] font-medium text-foreground',
  optionHint: 'text-[10px] text-muted-foreground',
} as const
