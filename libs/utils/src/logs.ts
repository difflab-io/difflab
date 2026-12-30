import { formatUtcTimestamp, parseStrictIsoUtc } from './datex.js'

// Types -----------------------------------------------------------------------
/** Supported severity level on structured JSONL log entries. */
export type LogEntryLevel = 'info' | 'warn' | 'error'

/** Overall format summary detected across parsed log lines. */
export type LogSourceFormat = 'jsonl' | 'plain' | 'mixed' | 'empty'

/** One parsed log line ready for UI presentation (structured JSONL or plain-text fallback). */
export type ParsedDisplayLogEntry =
  | {
      readonly kind: 'jsonl'
      readonly ts: string
      readonly displayTime: string
      readonly msg: string
      readonly level?: LogEntryLevel
      readonly event?: string
      readonly phase?: string
    }
  | {
      readonly kind: 'plain'
      readonly raw: string
    }

// API -------------------------------------------------------------------------
/** Normalize a raw severity label (`info`, `warn`, `warning`, `error`) or return `undefined`. */
export function normalizeLogLevel(value: unknown): LogEntryLevel | undefined {
  if (typeof value !== 'string') return undefined
  const lower = value.trim().toLowerCase()
  if (lower === 'info' || lower === 'error') return lower
  if (lower === 'warn' || lower === 'warning') return 'warn'
  return undefined
}

/** Trim an optional string tag (`event` or `phase`) and drop empty or non-string values. */
export function cleanLogTag(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

/** Parse one raw log line into a structured JSONL display entry or a plain-text fallback entry. */
export function parseDisplayLogLine(line: string): ParsedDisplayLogEntry {
  const trimmed = line.trim()
  if (trimmed.startsWith('{')) {
    try {
      const raw: unknown = JSON.parse(trimmed)
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        const obj = raw as Record<string, unknown>
        if (typeof obj.ts === 'string' && typeof obj.msg === 'string') {
          const ts = parseStrictIsoUtc(obj.ts)
          if (ts) {
            return {
              kind: 'jsonl',
              ts,
              displayTime: formatUtcTimestamp(ts),
              msg: obj.msg,
              level: normalizeLogLevel(obj.level),
              event: cleanLogTag(obj.event),
              phase: cleanLogTag(obj.phase),
            }
          }
        }
      }
    } catch {
      // Fall through to plain-text display for non-JSON lines.
    }
  }
  return { kind: 'plain', raw: line }
}

/** Parse a full raw log string into display entries plus detected overall format. */
export function parseDisplayLogContent(content: string | null): {
  readonly entries: ParsedDisplayLogEntry[]
  readonly format: LogSourceFormat
} {
  if (!content) return { entries: [], format: 'empty' }
  const entries = content
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map(parseDisplayLogLine)

  if (entries.length === 0) return { entries, format: 'empty' }

  let hasJsonl = false
  let hasPlain = false
  for (const entry of entries) {
    if (entry.kind === 'jsonl') hasJsonl = true
    else hasPlain = true
  }
  const format: LogSourceFormat = hasJsonl && hasPlain ? 'mixed' : hasJsonl ? 'jsonl' : 'plain'
  return { entries, format }
}
