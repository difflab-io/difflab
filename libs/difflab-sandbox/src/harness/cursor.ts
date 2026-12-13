import type { CodingHarnessEntryConfig } from 'difflab-config'
import type {
  CodingHarnessAdapter,
  HarnessCommandSpec,
  HarnessExecInput,
  HarnessStreamEvent,
} from './adapter.js'

// API -------------------------------------------------------------------------
/** Cursor Agent CLI (`cursor-agent`) harness adapter. */
export class CursorHarnessAdapter implements CodingHarnessAdapter {
  readonly kind = 'cursor' as const

  /** Resolve the `cursor-agent` binary path from config or default `'cursor-agent'`. */
  resolveBinary(config: CodingHarnessEntryConfig): string {
    return (config.binary ?? '').trim() || 'cursor-agent'
  }

  /** Build the autonomous `cursor-agent --print` invocation. */
  buildExecCommand(input: HarnessExecInput): HarnessCommandSpec {
    const args: string[] = ['--print']
    if (input.config.permissionMode === 'bypass') {
      args.push('--force')
    }
    if (input.config.outputFormat === 'stream-json' || input.config.outputFormat === 'json') {
      args.push('--output-format', 'stream-json')
    }
    const extraArgs = input.config.extraArgs ?? []
    if (extraArgs.length > 0) {
      args.push(...extraArgs)
    }
    args.push(input.prompt)
    return { bin: this.resolveBinary(input.config), args }
  }

  /** Parse a Cursor Agent JSON stream line when present. */
  parseStreamLine(line: string): HarnessStreamEvent | null {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{')) return null
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>
      if (typeof obj.session_id === 'string') {
        return { type: 'init', conversationId: obj.session_id }
      }
      if (typeof obj.text === 'string') {
        return { type: 'text_delta', text: obj.text }
      }
      return null
    } catch {
      return null
    }
  }

  /** Format a Cursor Agent event for human output. */
  formatDisplayEvent(event: HarnessStreamEvent): string | null {
    if (event.type === 'init') return `[session: ${event.conversationId}]\n`
    if (event.type === 'text_delta') return event.text
    if (event.type === 'result') return `[result: ${event.status}]\n`
    return null
  }

  /** Cursor Agent defaults to clean exit after turn completion. */
  buildResumeCommand(): HarnessCommandSpec | null {
    return null
  }
}
