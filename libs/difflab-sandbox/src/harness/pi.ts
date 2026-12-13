import type { CodingHarnessEntryConfig } from 'difflab-config'
import type {
  CodingHarnessAdapter,
  HarnessCommandSpec,
  HarnessExecInput,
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

  /** Parse a Pi JSON event line when present. */
  parseStreamLine(line: string): HarnessStreamEvent | null {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{')) return null
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>
      if (typeof obj.session_id === 'string') {
        return { type: 'init', conversationId: obj.session_id }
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
