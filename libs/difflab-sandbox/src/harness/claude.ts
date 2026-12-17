import type { CodingHarnessEntryConfig } from 'difflab-config'
import type {
  CodingHarnessAdapter,
  HarnessCommandSpec,
  HarnessExecInput,
  HarnessStreamEvent,
} from './adapter.js'

// API -------------------------------------------------------------------------
/** Claude Code (`claude`) harness adapter with stream-JSON parsing and `--resume` handoff. */
export class ClaudeHarnessAdapter implements CodingHarnessAdapter {
  readonly kind = 'claude' as const

  /** Resolve the `claude` binary path from config or default `'claude'`. */
  resolveBinary(config: CodingHarnessEntryConfig): string {
    return (config.binary ?? '').trim() || 'claude'
  }

  /** Build the autonomous `claude` invocation. */
  buildExecCommand(input: HarnessExecInput): HarnessCommandSpec {
    const args: string[] = []
    if (input.config.permissionMode === 'bypass') {
      args.push('--dangerously-skip-permissions')
    }
    args.push('--print')
    if (input.config.outputFormat === 'stream-json') {
      args.push('--output-format', 'stream-json', '--verbose')
    }
    const extraArgs = input.config.extraArgs ?? []
    if (extraArgs.length > 0) {
      args.push(...extraArgs)
    }
    args.push(input.prompt)
    return { bin: this.resolveBinary(input.config), args }
  }

  /** Parse a single `claude --output-format stream-json` line. */
  parseStreamLine(line: string): HarnessStreamEvent | null {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{')) return null
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>
      const type = typeof obj.type === 'string' ? obj.type : ''
      if (type === 'system' && obj.subtype === 'init' && typeof obj.session_id === 'string') {
        return { type: 'init', conversationId: obj.session_id }
      }
      if (type === 'assistant') {
        const message = obj.message as
          { content?: Array<{ type?: string; text?: string }> } | undefined
        const text = (message?.content ?? [])
          .filter((block) => block.type === 'text' && typeof block.text === 'string')
          .map((block) => block.text ?? '')
          .join('')
        if (text) return { type: 'text_delta', text: `${text}\n` }
      }
      if (type === 'result') {
        const status = typeof obj.subtype === 'string' ? obj.subtype : 'completed'
        const durationMs = typeof obj.duration_ms === 'number' ? obj.duration_ms : undefined
        const rawUsage = obj.usage as Record<string, unknown> | undefined
        const totalCostUsd = typeof obj.total_cost_usd === 'number' ? obj.total_cost_usd : undefined
        const modelUsage = obj.modelUsage as Record<string, unknown> | undefined
        const firstModel = modelUsage ? Object.keys(modelUsage)[0] : undefined
        const usage =
          rawUsage && typeof rawUsage === 'object'
            ? {
                ...(firstModel ? { model: firstModel } : {}),
                tokensInput: Number(rawUsage.input_tokens ?? 0),
                tokensOutput: Number(rawUsage.output_tokens ?? 0),
                tokensCached: Number(rawUsage.cache_read_input_tokens ?? 0),
                ...(totalCostUsd !== undefined
                  ? { costUsdMicros: Math.round(totalCostUsd * 1_000_000) }
                  : {}),
              }
            : undefined
        return {
          type: 'result',
          status,
          durationSeconds:
            durationMs !== undefined ? Math.round((durationMs / 1000) * 10) / 10 : undefined,
          ...(usage ? { usage } : {}),
        }
      }
      return null
    } catch {
      return null
    }
  }

  /** Format a normalized Claude stream event for human logs. */
  formatDisplayEvent(event: HarnessStreamEvent): string | null {
    switch (event.type) {
      case 'init':
        return `[session: ${event.conversationId}]\n`
      case 'text_delta':
        return event.text
      case 'step_start':
        return `[tool #${event.stepIndex} ${event.stepType}] ...\n`
      case 'step_done':
        return `[tool #${event.stepIndex} ${event.stepType}] done\n`
      case 'result': {
        const dur = event.durationSeconds !== undefined ? ` in ${event.durationSeconds}s` : ''
        return `[result: ${event.status}${dur}]\n`
      }
    }
  }

  /** Build the interactive resume command (`claude --resume <id>`). */
  buildResumeCommand(
    conversationId: string,
    config: CodingHarnessEntryConfig,
  ): HarnessCommandSpec | null {
    if (!conversationId.trim()) return null
    const args: string[] = []
    if (config.permissionMode === 'bypass') {
      args.push('--dangerously-skip-permissions')
    }
    args.push('--resume', conversationId.trim())
    return { bin: this.resolveBinary(config), args }
  }
}
