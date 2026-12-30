import { parseStrictIsoUtc, toValidUtcIso } from 'utils/datex'
import { cleanLogTag, normalizeLogLevel, type LogEntryLevel } from 'utils/logs'
import { defineArtifact } from '../artifact.js'

// Constants -------------------------------------------------------------------
const LEGACY_BRACKET_PATTERN = /^\[(\d{2})(\d{2})(\d{2})\s+(\d{2}):(\d{2}):(\d{2})\]:(?:\s*(.*))?$/
const ISO_TEXT_LINE_PATTERN =
  /^\[?(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:?\d{2}))\]?:?(?:\s+\[(info|warn|warning|error)\])?(?:\s+(.*))?$/i

// Types -----------------------------------------------------------------------
/** Severity level supported on structured `logs.jsonl` progress log entries. */
export type ProgressLogLevel = LogEntryLevel

/** Source line format recognized by `parseProgressLog`. */
export type ProgressLogFormat = 'jsonl' | 'legacy' | 'iso-text'

/** Structured JSONL record stored per line in `logs.jsonl`. */
export type ProgressLogRecord = {
  ts: string
  msg: string
  level?: ProgressLogLevel
  event?: string
  phase?: string
}

/** One parsed timestamped entry from a Difflab `logs.jsonl` or legacy `logs.txt` progress log. */
export type ProgressLogEntry = {
  timestampIso: string
  rawTimestamp: string
  message: string
  lineNumber: number
  format: ProgressLogFormat
  level?: ProgressLogLevel
  event?: string
  phase?: string
}

/** Structured representation of a Difflab `logs.jsonl` or legacy `logs.txt` file. */
export type ParsedProgressLog = {
  entries: ProgressLogEntry[]
  timestamps: string[]
  startedAt: string | null
  endedAt: string | null
  durationMs: number | null
  skippedLines: number
  format: 'jsonl' | 'legacy' | 'mixed' | 'empty'
}

/** Result returned by `convertProgressLogToJsonl` when upgrading legacy `logs.txt` content. */
export type ConvertedProgressLog = {
  jsonl: string
  convertedEntries: number
  fallbackLines: number
}

// API -------------------------------------------------------------------------
/** Serialize one structured progress log record into a single-line JSONL string. */
export function formatProgressLogRecord(record: ProgressLogRecord): string {
  const payload: ProgressLogRecord = {
    ts: record.ts,
    msg: record.msg,
  }
  if (record.level) payload.level = record.level
  if (record.event) payload.event = record.event
  if (record.phase) payload.phase = record.phase
  return JSON.stringify(payload)
}

/** Parse a `logs.jsonl` or legacy `logs.txt` body into structured UTC entries and elapsed duration. */
export function parseProgressLog(rawLog: string): ParsedProgressLog {
  const entries: ProgressLogEntry[] = []
  const timestamps: string[] = []
  let skippedLines = 0
  let jsonlCount = 0
  let legacyCount = 0

  const lines = rawLog.split(/\r?\n/)
  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = (lines[index] ?? '').trim()
    if (!trimmed) continue

    const entry = parseProgressLogLine(trimmed, index + 1)
    if (!entry) {
      skippedLines += 1
      continue
    }

    if (entry.format === 'jsonl') {
      jsonlCount += 1
    } else {
      legacyCount += 1
    }
    timestamps.push(entry.timestampIso)
    entries.push(entry)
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
    format: resolveOverallFormat(jsonlCount, legacyCount),
  }
}

/** Parse timestamps from a `logs.jsonl` or legacy `logs.txt` body into UTC ISO strings. */
export function parseLogTimestamps(rawLog: string): string[] {
  return parseProgressLog(rawLog).timestamps
}

/**
 * Convert legacy `logs.txt` (or mixed) content into normalized UTC ISO-8601 JSONL lines.
 * Unparseable non-empty lines are preserved with `event: "legacy_line"` using the last parsed
 * timestamp or `fallbackTimestampIso` so migration never silently drops history.
 */
export function convertProgressLogToJsonl(
  rawLog: string,
  options?: { fallbackTimestampIso?: string },
): ConvertedProgressLog {
  const lines = rawLog.split(/\r?\n/)
  const outputLines: string[] = []
  let convertedEntries = 0
  let fallbackLines = 0
  let lastTimestampIso =
    (options?.fallbackTimestampIso ? parseStrictIsoUtc(options.fallbackTimestampIso) : null) ??
    new Date(0).toISOString()

  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = (lines[index] ?? '').trim()
    if (!trimmed) continue

    const parsed = parseProgressLogLine(trimmed, index + 1)
    if (parsed) {
      lastTimestampIso = parsed.timestampIso
      convertedEntries += 1
      outputLines.push(
        formatProgressLogRecord({
          ts: parsed.timestampIso,
          msg: parsed.message,
          level: parsed.level,
          event: parsed.event,
          phase: parsed.phase,
        }),
      )
      continue
    }

    fallbackLines += 1
    outputLines.push(
      formatProgressLogRecord({
        ts: lastTimestampIso,
        msg: trimmed,
        event: 'legacy_line',
      }),
    )
  }

  return {
    jsonl: outputLines.length > 0 ? `${outputLines.join('\n')}\n` : '',
    convertedEntries,
    fallbackLines,
  }
}

/**
 * First-class `logs.jsonl` / legacy `logs.txt` progress log artifact contract built with `defineArtifact`.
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
    /** Return true when every parsed entry came from structured JSONL lines. */
    isJsonl: (parsed: ParsedProgressLog): boolean => parsed.format === 'jsonl',
  },
})

// Helpers ---------------------------------------------------------------------
function parseProgressLogLine(trimmed: string, lineNumber: number): ProgressLogEntry | null {
  if (trimmed.startsWith('{')) {
    return parseJsonlLine(trimmed, lineNumber)
  }
  return parseLegacyBracketLine(trimmed, lineNumber) ?? parseIsoTextLine(trimmed, lineNumber)
}

function parseJsonlLine(trimmed: string, lineNumber: number): ProgressLogEntry | null {
  let raw: unknown
  try {
    raw = JSON.parse(trimmed)
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  if (typeof record.ts !== 'string' || typeof record.msg !== 'string') return null

  const timestampIso = parseStrictIsoUtc(record.ts)
  if (!timestampIso) return null

  const entry: ProgressLogEntry = {
    timestampIso,
    rawTimestamp: record.ts.trim(),
    message: record.msg.trim(),
    lineNumber,
    format: 'jsonl',
  }
  const level = normalizeLogLevel(record.level)
  if (level) entry.level = level
  const event = cleanLogTag(record.event)
  if (event) entry.event = event
  const phase = cleanLogTag(record.phase)
  if (phase) entry.phase = phase
  return entry
}

function parseLegacyBracketLine(trimmed: string, lineNumber: number): ProgressLogEntry | null {
  const match = LEGACY_BRACKET_PATTERN.exec(trimmed)
  if (!match) return null
  const [, yy, mm, dd, hh, mi, ss, message = ''] = match
  const iso = toValidUtcIso(
    2000 + Number(yy),
    Number(mm),
    Number(dd),
    Number(hh),
    Number(mi),
    Number(ss),
  )
  if (!iso) return null
  return {
    timestampIso: iso,
    rawTimestamp: `${yy}${mm}${dd} ${hh}:${mi}:${ss}`,
    message: message.trim(),
    lineNumber,
    format: 'legacy',
  }
}

function parseIsoTextLine(trimmed: string, lineNumber: number): ProgressLogEntry | null {
  const match = ISO_TEXT_LINE_PATTERN.exec(trimmed)
  if (!match) return null
  const [, rawTs = '', rawLevel, rawMessage = ''] = match
  const timestampIso = parseStrictIsoUtc(rawTs)
  if (!timestampIso) return null

  const entry: ProgressLogEntry = {
    timestampIso,
    rawTimestamp: rawTs,
    message: rawMessage.trim(),
    lineNumber,
    format: 'iso-text',
  }
  const level = normalizeLogLevel(rawLevel)
  if (level) entry.level = level
  return entry
}

function resolveOverallFormat(
  jsonlCount: number,
  legacyCount: number,
): ParsedProgressLog['format'] {
  if (jsonlCount === 0 && legacyCount === 0) return 'empty'
  if (jsonlCount > 0 && legacyCount > 0) return 'mixed'
  return jsonlCount > 0 ? 'jsonl' : 'legacy'
}
