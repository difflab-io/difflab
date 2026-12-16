// Constants -------------------------------------------------------------------
const DAY_MS = 86_400_000

// API -------------------------------------------------------------------------
/** Format a `Date` as a UTC `YYYY-MM-DD` calendar date string. */
export function formatUtcDate(date: Date): string {
  const year = date.getUTCFullYear()
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const day = String(date.getUTCDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/** Convert an ISO-8601 timestamp into its UTC ISO-week Monday `YYYY-MM-DD`. */
export function toUtcWeekStart(isoTimestamp: string): string {
  const date = new Date(isoTimestamp)
  const utcDay = date.getUTCDay()
  const diffToMonday = utcDay === 0 ? -6 : 1 - utcDay
  const monday = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) + diffToMonday * DAY_MS,
  )
  return formatUtcDate(monday)
}

/** Convert an ISO-8601 timestamp into its UTC first-of-month `YYYY-MM-DD`. */
export function toUtcMonthStart(isoTimestamp: string): string {
  const date = new Date(isoTimestamp)
  const first = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1))
  return formatUtcDate(first)
}

/** Convert a `YYYY-MM-DD` bucket key or ISO timestamp into its UTC year key `YYYY-01-01`. */
export function toUtcYearStart(bucketStart: string): string {
  return `${bucketStart.slice(0, 4)}-01-01`
}
