import type { CodingHarnessEntryConfig } from 'difflab-config'
import type {
  CodingHarnessAdapter,
  HarnessCommandSpec,
  HarnessExecInput,
  HarnessResultUsage,
  HarnessStreamEvent,
} from './adapter.js'

// API -------------------------------------------------------------------------
/** Pi coding agent CLI (`pi`) harness adapter. */
export class PiHarnessAdapter implements CodingHarnessAdapter {
  readonly kind = 'pi' as const

  /** Resolve the `pi` binary path from config or default `'pi'`. */
  resolveBinary(config: CodingHarnessEntryConfig): string {
    return (config.binary ?? '').trim() || 'pi'
  }

  /** Build the autonomous `pi --print` invocation. */
  buildExecCommand(input: HarnessExecInput): HarnessCommandSpec {
    const args: string[] = ['--print']
    if (input.config.outputFormat === 'json' || input.config.outputFormat === 'stream-json') {
      args.push('--mode', 'json')
    }
    const extraArgs = input.config.extraArgs ?? []
    if (extraArgs.length > 0) {
      args.push(...extraArgs)
    }
    args.push(input.prompt)
    return { bin: this.resolveBinary(input.config), args }
  }

  /** Parse a Pi JSON event line (`pi --mode json`) when present. */
  parseStreamLine(line: string): HarnessStreamEvent | null {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{')) return null
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>
      if (obj.type === 'session' && typeof obj.id === 'string') {
        return { type: 'init', conversationId: obj.id }
      }
      if (typeof obj.session_id === 'string') {
        return { type: 'init', conversationId: obj.session_id }
      }
      if (obj.type === 'message_update' && isRecord(obj.assistantMessageEvent)) {
        const evt = obj.assistantMessageEvent
        if (evt.type === 'text_delta' && typeof evt.delta === 'string') {
          return { type: 'text_delta', text: evt.delta }
        }
        return null
      }
      if (obj.type === 'agent_end' && Array.isArray(obj.messages)) {
        const usage = aggregatePiAgentEndUsage(obj.messages)
        return { type: 'result', status: 'completed', ...(usage ? { usage } : {}) }
      }
      if (typeof obj.delta === 'string') {
        return { type: 'text_delta', text: obj.delta }
      }
      if (typeof obj.text === 'string') {
        return { type: 'text_delta', text: `${obj.text}\n` }
      }
      return null
    } catch {
      return null
    }
  }

  /** Format a Pi event for human output. */
  formatDisplayEvent(event: HarnessStreamEvent): string | null {
    if (event.type === 'init') return `[session: ${event.conversationId}]\n`
    if (event.type === 'text_delta') return event.text
    if (event.type === 'result') return `[result: ${event.status}]\n`
    return null
  }

  /** Pi defaults to clean exit after turn completion. */
  buildResumeCommand(): HarnessCommandSpec | null {
    return null
  }
}

// Helpers ---------------------------------------------------------------------
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asNonNegInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : 0
}

function aggregatePiAgentEndUsage(messages: readonly unknown[]): HarnessResultUsage | undefined {
  let model: string | undefined
  let tokensInput = 0
  let tokensOutput = 0
  let tokensCached = 0
  let costUsdTotal = 0
  let sawUsage = false

  for (const raw of messages) {
    if (!isRecord(raw) || raw.role !== 'assistant') continue
    if (typeof raw.model === 'string' && raw.model.trim()) {
      model = raw.model.trim()
    }
    if (!isRecord(raw.usage)) continue
    sawUsage = true
    tokensInput += asNonNegInt(raw.usage.input)
    tokensOutput += asNonNegInt(raw.usage.output)
    tokensCached += asNonNegInt(raw.usage.cacheRead) + asNonNegInt(raw.usage.cacheWrite)
    if (
      isRecord(raw.usage.cost) &&
      typeof raw.usage.cost.total === 'number' &&
      raw.usage.cost.total >= 0
    ) {
      costUsdTotal += raw.usage.cost.total
    }
  }

  if (!sawUsage && !model) return undefined
  return {
    ...(model ? { model } : {}),
    tokensInput,
    tokensOutput,
    tokensCached,
    ...(costUsdTotal > 0 ? { costUsdMicros: Math.round(costUsdTotal * 1_000_000) } : {}),
  }
}
