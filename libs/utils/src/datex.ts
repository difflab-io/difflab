// Constants -------------------------------------------------------------------
const DAY_MS = 86_400_000
const ISO_TIMESTAMP_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:?\d{2})$/

// API -------------------------------------------------------------------------
/** Format a `Date` as a UTC `YYYY-MM-DD` calendar date string. */
export function formatUtcDate(date: Date): string {
  const year = date.getUTCFullYear()
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const day = String(date.getUTCDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/** Format an ISO-8601 timestamp into deterministic `YYYY-MM-DD HH:MM:SSZ` UTC display text. */
export function formatUtcTimestamp(rawIso: string): string {
  const parsed = new Date(rawIso)
  if (Number.isNaN(parsed.getTime())) return rawIso
  return `${parsed.toISOString().slice(0, 19).replace('T', ' ')}Z`
}

/** Return true when numeric calendar date/time components form a real Gregorian UTC instant. */
export function isValidCalendarDateTime(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
): boolean {
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second))
  if (Number.isNaN(date.getTime())) return false
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() + 1 === month &&
    date.getUTCDate() === day &&
    date.getUTCHours() === hour &&
    date.getUTCMinutes() === minute &&
    date.getUTCSeconds() === second
  )
}

/** Convert numeric UTC calendar date/time components into an ISO-8601 string, or `null` if invalid. */
export function toValidUtcIso(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
): string | null {
  if (!isValidCalendarDateTime(year, month, day, hour, minute, second)) {
    return null
  }
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second))
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

/** Strictly parse an ISO-8601 timestamp with explicit timezone offset into normalized UTC ISO, or `null`. */
export function parseStrictIsoUtc(raw: string): string | null {
  const match = ISO_TIMESTAMP_PATTERN.exec(raw.trim())
  if (!match) return null
  const [, yyyy, mm, dd, hh, mi, ss, frac = '', tz = 'Z'] = match
  const year = Number(yyyy)
  const month = Number(mm)
  const day = Number(dd)
  const hour = Number(hh)
  const minute = Number(mi)
  const second = Number(ss)

  if (!isValidCalendarDateTime(year, month, day, hour, minute, second)) {
    return null
  }
  const offsetMs = parseTimezoneOffsetMs(tz)
  if (offsetMs === null) return null

  const ms = frac ? Number(frac.slice(0, 3).padEnd(3, '0')) : 0
  const utcMs = Date.UTC(year, month - 1, day, hour, minute, second, ms) - offsetMs
  const date = new Date(utcMs)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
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

// Helpers ---------------------------------------------------------------------
function parseTimezoneOffsetMs(tz: string): number | null {
  if (tz === 'Z' || tz === 'z') return 0
  const sign = tz.startsWith('-') ? -1 : 1
  const digits = tz.slice(1).replace(':', '')
  if (digits.length !== 4) return null
  const hours = Number(digits.slice(0, 2))
  const minutes = Number(digits.slice(2, 4))
  if (hours > 23 || minutes > 59) return null
  return sign * (hours * 60 + minutes) * 60_000
}
