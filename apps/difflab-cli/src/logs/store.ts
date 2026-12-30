import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import {
  formatProgressLogRecord,
  type ProgressLogLevel,
  type ProgressLogRecord,
} from 'difflab-templates'
import { hasErrorCode } from 'utils/osx'

// Constants -------------------------------------------------------------------
/** Canonical progress log filename owned internally by `difflab-cli`. */
export const PROGRESS_LOG_FILENAME = 'logs.jsonl'

const LEGACY_LOG_FILENAMES = new Set<string>([PROGRESS_LOG_FILENAME, 'logs.txt'])
const CONTROL_LINE_SEPARATOR_PATTERN = /[\r\n\v\f\0\u0085\u2028\u2029]/
const MAX_MESSAGE_BYTES = 2048
const MAX_TAG_BYTES = 128
const VALID_LEVELS = new Set<ProgressLogLevel>(['info', 'warn', 'error'])

// Types -----------------------------------------------------------------------
/** Error raised when a progress log path or payload violates safety or format constraints. */
export class ProgressLogError extends Error {}

/** Optional metadata attached to a structured UTC progress log entry. */
export type AppendProgressLogOptions = {
  readonly level?: ProgressLogLevel
  readonly event?: string
  readonly phase?: string
  readonly now?: Date
}

/** Result returned after appending one UTC JSONL line to an artifact directory's progress log. */
export type ProgressEntry = {
  readonly path: string
  readonly entry: string
  readonly record: ProgressLogRecord
}

// API -------------------------------------------------------------------------
/**
 * Append one structured UTC ISO-8601 JSONL entry to an existing physical artifact directory.
 * Owns the `logs.jsonl` filename internally while normalizing legacy `/logs.txt` and `/logs.jsonl`
 * caller paths for backward compatibility.
 */
export async function appendProgressLog(
  targetPath: string,
  message: string,
  options?: AppendProgressLogOptions | Date,
): Promise<ProgressEntry> {
  if (
    !message.trim() ||
    CONTROL_LINE_SEPARATOR_PATTERN.test(message) ||
    Buffer.byteLength(message, 'utf8') > MAX_MESSAGE_BYTES
  ) {
    throw new ProgressLogError('message must be one non-empty line of at most 2048 bytes')
  }

  const normalizedOptions: AppendProgressLogOptions =
    options instanceof Date ? { now: options } : (options ?? {})
  const now = normalizedOptions.now ?? new Date()
  if (Number.isNaN(now.getTime())) {
    throw new ProgressLogError('timestamp must be a valid Date')
  }

  const level = validateOptionalLevel(normalizedOptions.level)
  const event = validateOptionalTag(normalizedOptions.event, 'event')
  const phase = validateOptionalTag(normalizedOptions.phase, 'phase')

  const logPath = await resolveProgressLogPath(targetPath)

  const record: ProgressLogRecord = {
    ts: now.toISOString(),
    msg: message,
    ...(level ? { level } : {}),
    ...(event ? { event } : {}),
    ...(phase ? { phase } : {}),
  }
  const entry = formatProgressLogRecord(record)

  try {
    const existing = await lstat(logPath)
    if (existing.isSymbolicLink())
      throw new ProgressLogError(`${PROGRESS_LOG_FILENAME} must not be a symlink`)
    if (!existing.isFile())
      throw new ProgressLogError(`${PROGRESS_LOG_FILENAME} must be a regular file`)
  } catch (error) {
    if (!hasErrorCode(error, 'ENOENT')) throw error
  }

  let handle
  try {
    handle = await open(
      logPath,
      constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW,
      0o600,
    )
  } catch (error) {
    if (hasErrorCode(error, 'ELOOP')) {
      throw new ProgressLogError(`${PROGRESS_LOG_FILENAME} must not be a symlink`)
    }
    throw error
  }

  try {
    if (!(await handle.stat()).isFile()) {
      throw new ProgressLogError(`${PROGRESS_LOG_FILENAME} must be a regular file`)
    }
    const line = Buffer.from(`${entry}\n`, 'utf8')
    const { bytesWritten } = await handle.write(line)
    if (bytesWritten !== line.length) {
      throw new ProgressLogError('Could not append the full log line')
    }
  } finally {
    await handle.close()
  }

  return { path: logPath, entry, record }
}

// Helpers ---------------------------------------------------------------------
async function resolveProgressLogPath(inputPath: string): Promise<string> {
  if (!isAbsolute(inputPath) || resolve(inputPath) !== inputPath) {
    throw new ProgressLogError('path must be an absolute, normalized physical artifact directory')
  }

  const base = basename(inputPath)
  const hasLegacyFilename = LEGACY_LOG_FILENAMES.has(base)
  const artifactDir = hasLegacyFilename ? dirname(inputPath) : inputPath

  // Agents must pass the physical workspace-store directory, never the repository's .difflab symlink.
  let dirStat
  try {
    dirStat = await lstat(artifactDir)
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) {
      throw new ProgressLogError('path must be an existing physical artifact directory')
    }
    throw error
  }
  if (dirStat.isSymbolicLink()) {
    throw new ProgressLogError('path must not contain symlinked directories')
  }
  if (!dirStat.isDirectory()) {
    throw new ProgressLogError('path must be an existing physical artifact directory')
  }
  if ((await realpath(artifactDir)) !== artifactDir) {
    throw new ProgressLogError('path must not contain symlinked directories')
  }

  if (hasLegacyFilename) {
    try {
      const existingTarget = await lstat(inputPath)
      if (existingTarget.isSymbolicLink()) {
        throw new ProgressLogError(`${base} must not be a symlink`)
      }
      if (!existingTarget.isFile()) {
        throw new ProgressLogError(`${base} must be a regular file`)
      }
    } catch (error) {
      if (!hasErrorCode(error, 'ENOENT')) throw error
    }
  }

  return join(artifactDir, PROGRESS_LOG_FILENAME)
}

function validateOptionalLevel(level?: ProgressLogLevel): ProgressLogLevel | undefined {
  if (level === undefined) return undefined
  if (!VALID_LEVELS.has(level)) {
    throw new ProgressLogError('level must be one of info, warn, or error')
  }
  return level
}

function validateOptionalTag(value: string | undefined, field: string): string | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  if (
    !trimmed ||
    CONTROL_LINE_SEPARATOR_PATTERN.test(trimmed) ||
    Buffer.byteLength(trimmed, 'utf8') > MAX_TAG_BYTES
  ) {
    throw new ProgressLogError(
      `${field} must be one non-empty line of at most ${MAX_TAG_BYTES} bytes`,
    )
  }
  return trimmed
}
