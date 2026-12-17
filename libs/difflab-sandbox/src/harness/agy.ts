import type { CodingHarnessEntryConfig } from 'difflab-config'
import type {
  CodingHarnessAdapter,
  HarnessCommandSpec,
  HarnessExecInput,
  HarnessStreamEvent,
} from './adapter.js'

// API -------------------------------------------------------------------------
/** Antigravity CLI (`agy`) harness adapter matching `agyf` live stream-JSON formatting and `--conversation` resume. */
export class AgyHarnessAdapter implements CodingHarnessAdapter {
  readonly kind = 'agy' as const

  /** Resolve the `agy` binary path from config or default `'agy'`. */
  resolveBinary(config: CodingHarnessEntryConfig): string {
    return (config.binary ?? '').trim() || 'agy'
  }

  /** Build the autonomous `agy` invocation with permission mode, output format, extra args, and `--print <prompt>`. */
  buildExecCommand(input: HarnessExecInput): HarnessCommandSpec {
    const args: string[] = []
    if (input.config.permissionMode === 'bypass') {
      args.push('--dangerously-skip-permissions')
    }
    if (input.config.outputFormat === 'stream-json') {
      args.push('--output-format', 'stream-json')
    }
    const extraArgs = input.config.extraArgs ?? []
    if (extraArgs.length > 0) {
      args.push(...extraArgs)
    }
    args.push('--print', input.prompt)
    return { bin: this.resolveBinary(input.config), args }
  }

  /** Parse a single `agy --output-format stream-json` JSON line into a normalized `HarnessStreamEvent`. */
  parseStreamLine(line: string): HarnessStreamEvent | null {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{')) return null
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>
      return parseRealAgyEvent(obj) ?? parseLegacyAgyEvent(obj)
    } catch {
      return null
    }
  }

  /** Format a normalized `agy` stream event into human-readable output matching `agyf`. */
  formatDisplayEvent(event: HarnessStreamEvent): string | null {
    switch (event.type) {
      case 'init':
        return `[conversation: ${event.conversationId}]\n`
      case 'text_delta':
        return event.text
      case 'step_start':
        return `\n[step #${event.stepIndex} ${event.stepType}] ...\n`
      case 'step_done':
        return `[step #${event.stepIndex} ${event.stepType}] done\n`
      case 'result': {
        const dur = event.durationSeconds !== undefined ? ` in ${event.durationSeconds}s` : ''
        return `\n[result: ${event.status}${dur}]\n`
      }
    }
  }

  /** Build the interactive resume command (`agy --conversation <id>`). */
  buildResumeCommand(
    conversationId: string,
    config: CodingHarnessEntryConfig,
  ): HarnessCommandSpec | null {
    if (!conversationId.trim()) return null
    const args: string[] = []
    if (config.permissionMode === 'bypass') {
      args.push('--dangerously-skip-permissions')
    }
    args.push('--conversation', conversationId.trim())
    return { bin: this.resolveBinary(config), args }
  }
}

// Helpers ---------------------------------------------------------------------
function parseRealAgyEvent(obj: Record<string, unknown>): HarnessStreamEvent | null {
  const event = typeof obj.event === 'string' ? obj.event : ''
  if (!event) return null

  if (event === 'init') {
    const conversationId =
      typeof obj.conversation_id === 'string'
        ? obj.conversation_id
        : typeof obj.conversationId === 'string'
          ? obj.conversationId
          : ''
    return conversationId ? { type: 'init', conversationId } : null
  }

  if (event === 'step_update') {
    const update = obj.step_update as Record<string, unknown> | undefined
    if (!update || typeof update !== 'object') return null
    const textDelta = typeof update.text_delta === 'string' ? update.text_delta : ''
    if (textDelta) return { type: 'text_delta', text: textDelta }
    const stepIndex = Number(update.step_index ?? 0)
    const stepType = typeof update.step_type === 'string' ? update.step_type : 'step'
    const state = typeof update.state === 'string' ? update.state.toUpperCase() : ''
    if (state === 'ACTIVE') return { type: 'step_start', stepIndex, stepType }
    if (state === 'DONE') return { type: 'step_done', stepIndex, stepType }
    return null
  }

  if (event === 'result') {
    const res = (obj.result as Record<string, unknown> | undefined) ?? obj
    const status = typeof res.status === 'string' ? res.status.toLowerCase() : 'completed'
    const durationSeconds =
      typeof res.duration_seconds === 'number'
        ? Math.round(res.duration_seconds * 10) / 10
        : undefined
    const rawUsage = res.usage as Record<string, unknown> | undefined
    const usage =
      rawUsage && typeof rawUsage === 'object'
        ? {
            tokensInput: Number(rawUsage.input_tokens ?? 0),
            tokensOutput: Number(rawUsage.output_tokens ?? 0),
            tokensCached: Number(rawUsage.cache_read_tokens ?? 0),
          }
        : undefined
    return { type: 'result', status, durationSeconds, ...(usage ? { usage } : {}) }
  }

  return null
}

function parseLegacyAgyEvent(obj: Record<string, unknown>): HarnessStreamEvent | null {
  const type = typeof obj.type === 'string' ? obj.type : ''
  if (!type) return null

  if (type === 'init' || type === 'session.init') {
    const conversationId =
      typeof obj.conversation_id === 'string'
        ? obj.conversation_id
        : typeof obj.conversationId === 'string'
          ? obj.conversationId
          : ''
    if (conversationId) return { type: 'init', conversationId }
  }
  if (type === 'text_delta' || type === 'assistant_delta' || type === 'delta') {
    const text =
      typeof obj.text === 'string' ? obj.text : typeof obj.delta === 'string' ? obj.delta : ''
    if (text) return { type: 'text_delta', text }
  }
  if (type === 'step_start' || type === 'tool_start') {
    const stepIndex =
      typeof obj.step_index === 'number' ? obj.step_index : Number(obj.stepIndex ?? 0)
    const stepType =
      typeof obj.step_type === 'string'
        ? obj.step_type
        : typeof obj.tool === 'string'
          ? obj.tool
          : 'step'
    return { type: 'step_start', stepIndex, stepType }
  }
  if (type === 'step_done' || type === 'tool_done') {
    const stepIndex =
      typeof obj.step_index === 'number' ? obj.step_index : Number(obj.stepIndex ?? 0)
    const stepType =
      typeof obj.step_type === 'string'
        ? obj.step_type
        : typeof obj.tool === 'string'
          ? obj.tool
          : 'step'
    return { type: 'step_done', stepIndex, stepType }
  }
  if (type === 'result' || type === 'done') {
    const status = typeof obj.status === 'string' ? obj.status : 'completed'
    const durationMs =
      typeof obj.duration_ms === 'number'
        ? obj.duration_ms
        : typeof obj.durationMs === 'number'
          ? obj.durationMs
          : undefined
    const durationSeconds =
      typeof obj.duration_seconds === 'number'
        ? obj.duration_seconds
        : durationMs !== undefined
          ? Math.round((durationMs / 1000) * 10) / 10
          : undefined
    return { type: 'result', status, durationSeconds }
  }
  return null
}
