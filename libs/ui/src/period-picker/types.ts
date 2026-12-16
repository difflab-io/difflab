// Types -----------------------------------------------------------------------
/** Supported period granularities for `PeriodPicker`. */
export type PeriodKind = 'all' | 'year' | 'quarter' | 'month'

/** One selectable period entry returned by `buildPeriodOptions` and emitted by `PeriodPicker`. */
export type PeriodOption = {
  id: string
  kind: PeriodKind
  label: string
  hint: string
  from: string
  to: string
}

/** Selected period value emitted when the user chooses a range in `PeriodPicker`. */
export type PeriodSelection = PeriodOption

/** Props accepted by `PeriodPicker`. */
export type PeriodPickerProps = {
  from: string
  to: string
  minDate?: string | null
  maxDate?: string | null
  defaultKind?: PeriodKind
  onSelect: (selection: PeriodSelection) => void
  class?: string
  triggerClass?: string
  ariaLabel?: string
}
