import { defineArtifact } from '../artifact.js'

// Constants -------------------------------------------------------------------
const LOG_LINE_PATTERN = /^\[(\d{2})(\d{2})(\d{2})\s+(\d{2}):(\d{2}):(\d{2})\]:(?:\s*(.*))?$/

// Types -----------------------------------------------------------------------
/** One parsed timestamped entry from a Difflab `logs.txt` progress log. */
export type ProgressLogEntry = {
  timestampIso: string
  rawTimestamp: string
  message: string
  lineNumber: number
}

/** Structured representation of a Difflab `logs.txt` file. */
export type ParsedProgressLog = {
  entries: ProgressLogEntry[]
  timestamps: string[]
  startedAt: string | null
  endedAt: string | null
  durationMs: number | null
  skippedLines: number
}

// API -------------------------------------------------------------------------
/** Parse a `logs.txt` body into structured timestamped entries, UTC ISO timestamps, and elapsed duration. */
export function parseProgressLog(logsTxt: string): ParsedProgressLog {
  const entries: ProgressLogEntry[] = []
  const timestamps: string[] = []
  let skippedLines = 0

  const lines = logsTxt.split(/\r?\n/)
  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = (lines[index] ?? '').trim()
    if (!trimmed) continue
    const match = LOG_LINE_PATTERN.exec(trimmed)
    if (!match) {
      skippedLines += 1
      continue
    }
    const [, yy, mm, dd, hh, mi, ss, message = ''] = match
    const iso = toValidUtcIso(yy ?? '', mm ?? '', dd ?? '', hh ?? '', mi ?? '', ss ?? '')
    if (!iso) {
      skippedLines += 1
      continue
    }
    timestamps.push(iso)
    entries.push({
      timestampIso: iso,
      rawTimestamp: `${yy}${mm}${dd} ${hh}:${mi}:${ss}`,
      message: message.trim(),
      lineNumber: index + 1,
    })
  }

  const startedAt = timestamps[0] ?? null
  const endedAt = timestamps.length > 0 ? (timestamps[timestamps.length - 1] ?? null) : null
  const durationMs =
    startedAt !== null && endedAt !== null
      ? Math.max(0, new Date(endedAt).getTime() - new Date(startedAt).getTime())
      : null

  return {
    entries,
    timestamps,
    startedAt,
    endedAt,
    durationMs,
    skippedLines,
  }
}

/** Parse `[YYMMDD HH:MM:SS]:` timestamp prefixes from a `logs.txt` body into UTC ISO strings. */
export function parseLogTimestamps(logsTxt: string): string[] {
  return parseProgressLog(logsTxt).timestamps
}

/**
 * First-class `logs.txt` progress log artifact contract built with `defineArtifact`.
 * Parses once into structured entries plus convenience query helpers.
 */
export const ProgressLogArtifact = defineArtifact({
  name: 'progress-log',
  parse: parseProgressLog,
  methods: {
    /** Return true when the log contains zero valid timestamped entries. */
    isEmpty: (parsed: ParsedProgressLog): boolean => parsed.entries.length === 0,
    /** Return the number of valid timestamped entries recorded in the log. */
    entryCount: (parsed: ParsedProgressLog): number => parsed.entries.length,
  },
})

// Helpers ---------------------------------------------------------------------
function toValidUtcIso(
  yy: string,
  mm: string,
  dd: string,
  hh: string,
  mi: string,
  ss: string,
): string | null {
  const year = 2000 + Number(yy)
  const month = Number(mm)
  const day = Number(dd)
  const hour = Number(hh)
  const minute = Number(mi)
  const second = Number(ss)
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second))
  if (Number.isNaN(date.getTime())) return null
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() + 1 !== month ||
    date.getUTCDate() !== day ||
    date.getUTCHours() !== hour ||
    date.getUTCMinutes() !== minute ||
    date.getUTCSeconds() !== second
  ) {
    return null
  }
  return date.toISOString()
}
