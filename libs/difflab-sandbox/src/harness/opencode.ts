import type { CodingHarnessEntryConfig } from 'difflab-config'
import type {
  CodingHarnessAdapter,
  HarnessCommandSpec,
  HarnessExecInput,
  HarnessStreamEvent,
} from './adapter.js'

// API -------------------------------------------------------------------------
/** OpenCode CLI (`opencode`) harness adapter. */
export class OpenCodeHarnessAdapter implements CodingHarnessAdapter {
  readonly kind = 'opencode' as const

  /** Resolve the `opencode` binary path from config or default `'opencode'`. */
  resolveBinary(config: CodingHarnessEntryConfig): string {
    return (config.binary ?? '').trim() || 'opencode'
  }

  /** Build the autonomous `opencode run` invocation. */
  buildExecCommand(input: HarnessExecInput): HarnessCommandSpec {
    const args: string[] = ['run']
    if (input.config.outputFormat === 'json' || input.config.outputFormat === 'stream-json') {
      args.push('--format', 'json')
    }
    const extraArgs = input.config.extraArgs ?? []
    if (extraArgs.length > 0) {
      args.push(...extraArgs)
    }
    args.push(input.prompt)
    return { bin: this.resolveBinary(input.config), args }
  }

  /** Parse an OpenCode JSON output line when present. */
  parseStreamLine(line: string): HarnessStreamEvent | null {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{')) return null
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>
      if (typeof obj.sessionId === 'string') {
        return { type: 'init', conversationId: obj.sessionId }
      }
      if (typeof obj.text === 'string') {
        return { type: 'text_delta', text: `${obj.text}\n` }
      }
      return null
    } catch {
      return null
    }
  }

  /** Format an OpenCode event for human output. */
  formatDisplayEvent(event: HarnessStreamEvent): string | null {
    if (event.type === 'init') return `[session: ${event.conversationId}]\n`
    if (event.type === 'text_delta') return event.text
    if (event.type === 'result') return `[result: ${event.status}]\n`
    return null
  }

  /** OpenCode exits cleanly after run completion unless interactive resume is later supported. */
  buildResumeCommand(): HarnessCommandSpec | null {
    return null
  }
}
