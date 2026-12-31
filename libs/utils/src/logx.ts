import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { LogTapeTransport } from '@loglayer/transport-logtape'
import {
  configureSync,
  defaultTextFormatter,
  getConfig,
  getJsonLinesFormatter,
  getLogger as logtapeGetLogger,
  resetSync,
  type Logger,
  type LogLevel,
  type LogRecord,
  type Sink,
} from '@logtape/logtape'
import { LogLayer, type ILogLayer } from 'loglayer'

// Constants -------------------------------------------------------------------
const LOG_LEVELS: readonly LogLevel[] = ['trace', 'debug', 'info', 'warning', 'error', 'fatal']
const LOG_FORMATS: readonly LogFormat[] = ['text', 'jsonl']
const REQUEST_ID_PATTERN = /^[\x21-\x7e]{1,128}$/
const CLOUD_LOGGING_SEVERITY: Readonly<Record<LogLevel, string>> = {
  trace: 'DEBUG',
  debug: 'DEBUG',
  info: 'INFO',
  warning: 'WARNING',
  error: 'ERROR',
  fatal: 'CRITICAL',
}
const baseJsonLinesFormatter = getJsonLinesFormatter({ properties: 'flatten' })
const wideEventStorage = new AsyncLocalStorage<Record<string, unknown>>()

/** Canonical HTTP header name used to propagate request correlation IDs. */
export const REQUEST_ID_HEADER = 'x-request-id'

// Types -----------------------------------------------------------------------
/** Supported log serialization formats (`text` for terminals, `jsonl` for containers). */
export type LogFormat = 'text' | 'jsonl'

/** Header container accepted by `resolveRequestId`. */
export type RequestHeaderSource = Headers | Record<string, string | string[] | undefined>

export type { ILogLayer, Logger, LogLevel, LogRecord, Sink }

/** Startup configuration for application logging sinks. */
export type LoggingConfig = {
  category: string | readonly string[]
  level?: LogLevel
  format?: LogFormat
  stderr?: boolean
  sinks?: Record<string, Sink>
}

// API -------------------------------------------------------------------------
/** Acquire a minimal `@logtape/logtape` library logger without configuring sinks. */
export function createLibLogger(category: string | readonly string[]): Logger {
  return logtapeGetLogger(normalizeCategory(category))
}

/** Create a `LogLayer` application logger backed by `@logtape/logtape` for structured wide events. */
export function createAppLogger(category: string | readonly string[]): ILogLayer {
  return new LogLayer({
    transport: new LogTapeTransport({ logger: createLibLogger(category) }),
  })
}

/** Parse a raw log level string (accepting `warn` as an alias for `warning`), falling back to `fallback`. */
export function parseLogLevel(raw: string | undefined, fallback: LogLevel = 'warning'): LogLevel {
  const normalized = (raw ?? '').trim().toLowerCase()
  if (normalized === 'warn') return 'warning'
  return (LOG_LEVELS as readonly string[]).includes(normalized)
    ? (normalized as LogLevel)
    : fallback
}

/** Parse a raw log serialization format string, falling back to `fallback`. */
export function parseLogFormat(raw: string | undefined, fallback: LogFormat = 'text'): LogFormat {
  const normalized = (raw ?? '').trim().toLowerCase()
  return (LOG_FORMATS as readonly string[]).includes(normalized)
    ? (normalized as LogFormat)
    : fallback
}

/** Extract a safe `x-request-id` correlation value from request headers, or generate a fresh UUID. */
export function resolveRequestId(headers?: RequestHeaderSource): string {
  const raw = readHeaderValue(headers, REQUEST_ID_HEADER)?.trim()
  if (raw && REQUEST_ID_PATTERN.test(raw)) {
    return raw
  }
  return randomUUID()
}

/** Return the active request's `request_id` from `AsyncLocalStorage`, if inside `runWithWideEvent`. */
export function getActiveRequestId(): string | undefined {
  const value = wideEventStorage.getStore()?.request_id
  return typeof value === 'string' ? value : undefined
}

/** Configure application sinks (`stderr` and any custom sinks) idempotently for `options.category`. */
export function configureAppLogger(options: LoggingConfig): void {
  if (getConfig() != null) return

  const level = options.level ?? 'warning'
  const format = options.format ?? 'text'
  const formatter = format === 'jsonl' ? formatCloudJsonLine : defaultTextFormatter
  const sinks: Record<string, Sink> = {}
  const activeSinks: string[] = []

  if (options.stderr !== false) {
    sinks.stderr = (record) => {
      process.stderr.write(formatter(record))
    }
    activeSinks.push('stderr')
  }

  for (const [name, sink] of Object.entries(options.sinks ?? {})) {
    sinks[name] = sink
    activeSinks.push(name)
  }

  configureSync({
    sinks,
    loggers: [
      { category: normalizeCategory(options.category), lowestLevel: level, sinks: activeSinks },
      { category: ['logtape', 'meta'], lowestLevel: 'warning', sinks: activeSinks },
      { category: [], lowestLevel: 'fatal', sinks: [] },
    ],
  })
}

/** Reset configured LogTape sinks and loggers (intended for tests). */
export function resetAppLogger(): void {
  resetSync()
}

/** Attach structured fields to the active request's wide-event log record. */
export function annotateWideEvent(fields: Record<string, unknown>): void {
  const store = wideEventStorage.getStore()
  if (store) Object.assign(store, fields)
}

/** Run `fn` inside a request scope and emit one canonical LogLayer wide-event record on completion. */
export async function runWithWideEvent<T>(
  logger: ILogLayer,
  eventName: string,
  initialFields: Record<string, unknown>,
  fn: () => Promise<T>,
): Promise<T> {
  const requestId =
    typeof initialFields.request_id === 'string' &&
    REQUEST_ID_PATTERN.test(initialFields.request_id)
      ? initialFields.request_id
      : randomUUID()
  const startedAt = performance.now()
  const fields: Record<string, unknown> = { ...initialFields, request_id: requestId }
  let failed = false

  return await wideEventStorage.run(fields, async () => {
    try {
      return await fn()
    } catch (error) {
      failed = true
      fields.error = error instanceof Error ? error.message : String(error)
      throw error
    } finally {
      fields.duration_ms = Math.round((performance.now() - startedAt) * 100) / 100
      if (failed) {
        logger.withMetadata(fields).error(eventName)
      } else {
        logger.withMetadata(fields).info(eventName)
      }
    }
  })
}

// Helpers ---------------------------------------------------------------------
function normalizeCategory(category: string | readonly string[]): string[] {
  return typeof category === 'string' ? [category] : [...category]
}

function formatCloudJsonLine(record: LogRecord): string {
  const line = baseJsonLinesFormatter(record)
  const severity = CLOUD_LOGGING_SEVERITY[record.level] ?? 'DEFAULT'
  if (
    line.startsWith('{') &&
    !Object.prototype.hasOwnProperty.call(record.properties, 'severity')
  ) {
    return `{"severity":${JSON.stringify(severity)},${line.slice(1)}`
  }
  return line
}

function readHeaderValue(
  headers: RequestHeaderSource | undefined,
  headerName: string,
): string | undefined {
  if (!headers) return undefined
  if (headers instanceof Headers) {
    return headers.get(headerName) ?? undefined
  }
  const target = headerName.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== target) continue
    if (Array.isArray(value)) return value[0]
    return value
  }
  return undefined
}
