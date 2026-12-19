import { isObject, lstatOrNull, readTextOrNull } from 'utils/fsx'
import type { HarnessId } from '../harness.js'
import {
  extractRawHarnessUsage,
  parseRawHarnessUsagePayload,
  type HarnessUsageData,
} from '../usage/parser.js'

// Constants -------------------------------------------------------------------
const MAX_TRANSCRIPT_BYTES = 20 * 1024 * 1024
const DEFAULT_MAX_ENTRIES = 500
const DEFAULT_MAX_TEXT_CHARS = 4_000

// Types -----------------------------------------------------------------------
/** Normalized role for a captured coding-agent session log entry. */
export type HarnessSessionLogRole = 'user' | 'assistant' | 'tool' | 'system'

/** Normalized turn or tool log entry extracted from a harness hook payload or transcript. */
export type HarnessSessionLogEntry = {
  timestamp: string | null
  role: HarnessSessionLogRole
  model: string | null
  text: string | null
  toolName: string | null
}

/** Normalized session metadata, turn/tool log entries, and token usage captured from a harness hook. */
export type HarnessSessionData = {
  harness: HarnessId
  sessionId: string | null
  hookEvent: string | null
  cwd: string | null
  workspacePaths: string[]
  transcriptPath: string | null
  startedAt: string | null
  endedAt: string | null
  humanTurns: number
  assistantTurns: number
  toolCalls: number
  entries: HarnessSessionLogEntry[]
  usage: HarnessUsageData | null
}

/** Options for extracting session metadata, log entries, and usage from a harness hook payload. */
export type ExtractHarnessSessionOptions = {
  raw: string
  harness: HarnessId
  maxEntries?: number
  maxTextChars?: number
}

type SessionLogAccumulator = {
  startedAt: string | null
  endedAt: string | null
  humanTurns: number
  assistantTurns: number
  toolCalls: number
  entries: HarnessSessionLogEntry[]
  maxEntries: number
  maxTextChars: number
}

// API -------------------------------------------------------------------------
/** Parse session metadata, inline log entries, and inline usage from a harness JSON hook payload. */
export function parseHarnessSessionPayload(
  raw: string,
  harness: HarnessId,
  options: { maxEntries?: number; maxTextChars?: number } = {},
): HarnessSessionData | null {
  const parsed = parseJsonObject(raw)
  if (!parsed) return null
  const usage = parseRawHarnessUsagePayload(raw, harness)
  return buildSessionData(parsed, harness, usage, options, [])
}

/**
 * Extract normalized session metadata, turn/tool log entries, and token usage from a harness
 * hook stdin payload and any referenced JSONL transcript file. Strictly fail-open.
 */
export async function extractHarnessSession(
  options: ExtractHarnessSessionOptions,
): Promise<HarnessSessionData | null> {
  const parsed = parseJsonObject(options.raw)
  if (!parsed) return null

  const usage = await extractRawHarnessUsage({
    raw: options.raw,
    harness: options.harness,
  })
  const transcriptPath = readTranscriptPath(parsed)
  const transcriptLines = transcriptPath ? await readTranscriptObjects(transcriptPath) : []
  return buildSessionData(parsed, options.harness, usage, options, transcriptLines)
}

// Helpers ---------------------------------------------------------------------
function buildSessionData(
  parsed: Record<string, unknown>,
  harness: HarnessId,
  usage: HarnessUsageData | null,
  options: { maxEntries?: number; maxTextChars?: number },
  transcriptObjects: readonly Record<string, unknown>[],
): HarnessSessionData | null {
  const sessionId = readFirstString(parsed, [
    'session_id',
    'sessionId',
    'sessionID',
    'conversationId',
    'conversation_id',
  ])
  const hookEvent = readFirstString(parsed, ['hook_event_name', 'hookEventName', 'event', 'type'])
  const cwd = readFirstString(parsed, ['cwd', 'workingDirectory', 'directory'])
  const workspacePaths = readWorkspacePaths(parsed, cwd)
  const transcriptPath = readTranscriptPath(parsed)

  const acc: SessionLogAccumulator = {
    startedAt: readTimestamp(parsed),
    endedAt: readTimestamp(parsed),
    humanTurns: 0,
    assistantTurns: 0,
    toolCalls: 0,
    entries: [],
    maxEntries: options.maxEntries ?? DEFAULT_MAX_ENTRIES,
    maxTextChars: options.maxTextChars ?? DEFAULT_MAX_TEXT_CHARS,
  }

  for (const lineObj of transcriptObjects) {
    collectEntryFromObject(lineObj, acc)
  }

  const inlineItems = Array.isArray(parsed.entries)
    ? parsed.entries
    : Array.isArray(parsed.messages)
      ? parsed.messages
      : []
  for (const item of inlineItems) {
    if (isObject(item)) collectEntryFromObject(item, acc)
  }

  const lastUserInput = readFirstString(parsed, ['lastUserInput'])
  if (lastUserInput && acc.humanTurns === 0) {
    recordEntry(acc, {
      timestamp: readTimestamp(parsed),
      role: 'user',
      model: null,
      text: truncateText(lastUserInput, acc.maxTextChars),
      toolName: null,
    })
  }

  if (!sessionId && !hookEvent && !transcriptPath && acc.entries.length === 0 && usage === null) {
    return null
  }

  return {
    harness,
    sessionId,
    hookEvent,
    cwd,
    workspacePaths,
    transcriptPath,
    startedAt: acc.startedAt,
    endedAt: acc.endedAt,
    humanTurns: acc.humanTurns,
    assistantTurns: acc.assistantTurns,
    toolCalls: acc.toolCalls,
    entries: acc.entries,
    usage,
  }
}

function collectEntryFromObject(obj: Record<string, unknown>, acc: SessionLogAccumulator): void {
  const ts = readTimestamp(obj)
  updateTimeBounds(acc, ts)

  if (isObject(obj.message)) {
    collectMessageObject(obj.message, ts, acc)
    return
  }

  if (isObject(obj.payload)) {
    const payload = obj.payload
    if (payload.type === 'message') {
      collectMessageObject(payload, ts, acc)
      return
    }
    if (payload.type === 'function_call' && typeof payload.name === 'string') {
      recordEntry(acc, {
        timestamp: ts,
        role: 'tool',
        model: null,
        text: null,
        toolName: payload.name,
      })
      return
    }
  }

  if (isObject(obj.toolCall) && typeof obj.toolCall.name === 'string') {
    recordEntry(acc, {
      timestamp: ts,
      role: 'tool',
      model: readModelName(obj),
      text: null,
      toolName: obj.toolCall.name,
    })
    return
  }

  if (typeof obj.role === 'string') {
    collectMessageObject(obj, ts, acc)
  }
}

function collectMessageObject(
  msg: Record<string, unknown>,
  fallbackTs: string | null,
  acc: SessionLogAccumulator,
): void {
  const role = normalizeRole(msg.role)
  if (!role) return
  const ts = readTimestamp(msg) ?? fallbackTs
  const model = readModelName(msg)
  const toolNames = extractToolNames(msg.content)
  const text = extractMessageText(msg.content ?? msg.text, acc.maxTextChars)

  recordEntry(acc, {
    timestamp: ts,
    role,
    model,
    text,
    toolName: readFirstString(msg, ['toolName', 'tool_name']),
  })

  for (const name of toolNames) {
    recordEntry(acc, {
      timestamp: ts,
      role: 'tool',
      model,
      text: null,
      toolName: name,
    })
  }
}

function recordEntry(acc: SessionLogAccumulator, entry: HarnessSessionLogEntry): void {
  updateTimeBounds(acc, entry.timestamp)
  if (entry.role === 'user') acc.humanTurns += 1
  else if (entry.role === 'assistant') acc.assistantTurns += 1
  else if (entry.role === 'tool') acc.toolCalls += 1
  if (acc.entries.length < acc.maxEntries) {
    acc.entries.push(entry)
  }
}

async function readTranscriptObjects(filePath: string): Promise<Record<string, unknown>[]> {
  try {
    const info = await lstatOrNull(filePath)
    if (!info || !info.isFile() || info.size > MAX_TRANSCRIPT_BYTES) return []
    const text = await readTextOrNull(filePath)
    if (!text?.trim()) return []

    const objects: Record<string, unknown>[] = []
    for (const rawLine of text.split(/\r?\n/)) {
      const obj = parseJsonObject(rawLine)
      if (obj) objects.push(obj)
    }
    return objects
  } catch {
    return []
  }
}

function extractMessageText(content: unknown, maxChars: number): string | null {
  if (typeof content === 'string') {
    const trimmed = content.trim()
    return trimmed ? truncateText(trimmed, maxChars) : null
  }
  if (!Array.isArray(content)) return null
  const parts: string[] = []
  for (const block of content) {
    if (typeof block === 'string' && block.trim()) {
      parts.push(block.trim())
    } else if (isObject(block)) {
      const text = readFirstString(block, ['text', 'input_text', 'output_text'])
      if (text) parts.push(text)
    }
  }
  if (parts.length === 0) return null
  return truncateText(parts.join('\n'), maxChars)
}

function extractToolNames(content: unknown): string[] {
  if (!Array.isArray(content)) return []
  const names: string[] = []
  for (const block of content) {
    if (
      isObject(block) &&
      (block.type === 'tool_use' || block.type === 'tool_call') &&
      typeof block.name === 'string' &&
      block.name.trim()
    ) {
      names.push(block.name.trim())
    }
  }
  return names
}

function normalizeRole(value: unknown): HarnessSessionLogRole | null {
  if (typeof value !== 'string') return null
  const lower = value.trim().toLowerCase()
  if (lower === 'user' || lower === 'human') return 'user'
  if (lower === 'assistant' || lower === 'model') return 'assistant'
  if (lower === 'tool' || lower === 'tool_result') return 'tool'
  if (lower === 'system' || lower === 'developer') return 'system'
  return null
}

function readWorkspacePaths(parsed: Record<string, unknown>, cwd: string | null): string[] {
  if (Array.isArray(parsed.workspacePaths)) {
    return parsed.workspacePaths.filter(
      (item): item is string => typeof item === 'string' && item.trim().length > 0,
    )
  }
  return cwd ? [cwd] : []
}

function readTranscriptPath(obj: Record<string, unknown>): string | null {
  return readFirstString(obj, ['transcript_path', 'transcriptPath', 'rollout_path', 'session_path'])
}

function readModelName(obj: Record<string, unknown>): string | null {
  const val = readFirstString(obj, ['model', 'modelName', 'modelId', 'modelID'])
  return val && val !== 'auto' ? val : null
}

function readTimestamp(obj: Record<string, unknown>): string | null {
  const raw = obj.timestamp ?? obj.createdAt ?? obj.at ?? obj.ts
  if (typeof raw === 'string' && raw.trim()) return raw.trim()
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return new Date(raw).toISOString()
  }
  return null
}

function updateTimeBounds(acc: SessionLogAccumulator, ts: string | null): void {
  if (!ts) return
  const ms = Date.parse(ts)
  if (Number.isNaN(ms)) return
  if (!acc.startedAt || ms < Date.parse(acc.startedAt)) acc.startedAt = ts
  if (!acc.endedAt || ms > Date.parse(acc.endedAt)) acc.endedAt = ts
}

function readFirstString(obj: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const val = obj[key]
    if (typeof val === 'string' && val.trim()) return val.trim()
  }
  return null
}

function parseJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed: unknown = JSON.parse(trimmed)
    return isObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

function truncateText(text: string, maxChars: number): string {
  return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text
}
