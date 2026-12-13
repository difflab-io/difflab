import type { CodingHarnessEntryConfig } from 'difflab-config'
import type {
  CodingHarnessAdapter,
  HarnessCommandSpec,
  HarnessExecInput,
  HarnessStreamEvent,
} from './adapter.js'

// API -------------------------------------------------------------------------
/** OpenAI Codex CLI (`codex`) harness adapter with `codex exec --json` parsing and `codex resume` handoff. */
export class CodexHarnessAdapter implements CodingHarnessAdapter {
  readonly kind = 'codex' as const

  /** Resolve the `codex` binary path from config or default `'codex'`. */
  resolveBinary(config: CodingHarnessEntryConfig): string {
    return (config.binary ?? '').trim() || 'codex'
  }

  /** Build the autonomous `codex exec` invocation. */
  buildExecCommand(input: HarnessExecInput): HarnessCommandSpec {
    const args: string[] = ['exec']
    if (input.config.permissionMode === 'bypass') {
      args.push('--dangerously-bypass-approvals-and-sandbox')
    } else if (input.config.permissionMode === 'full-auto') {
      args.push('--full-auto')
    }
    args.push('--skip-git-repo-check')
    if (input.config.outputFormat === 'json' || input.config.outputFormat === 'stream-json') {
      args.push('--json')
    }
    const extraArgs = input.config.extraArgs ?? []
    if (extraArgs.length > 0) {
      args.push(...extraArgs)
    }
    args.push(input.prompt)
    return { bin: this.resolveBinary(input.config), args }
  }

  /** Parse a single `codex exec --json` JSONL event. */
  parseStreamLine(line: string): HarnessStreamEvent | null {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{')) return null
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>
      const type = typeof obj.type === 'string' ? obj.type : ''
      if (type === 'thread.started' && typeof obj.thread_id === 'string') {
        return { type: 'init', conversationId: obj.thread_id }
      }
      if (type === 'item.completed') {
        const item = obj.item as { type?: string; text?: string } | undefined
        if (item?.type === 'agent_message' && typeof item.text === 'string') {
          return { type: 'text_delta', text: `${item.text}\n` }
        }
      }
      if (type === 'turn.completed') {
        return { type: 'result', status: 'completed' }
      }
      return null
    } catch {
      return null
    }
  }

  /** Format a normalized Codex event for human logs. */
  formatDisplayEvent(event: HarnessStreamEvent): string | null {
    switch (event.type) {
      case 'init':
        return `[thread: ${event.conversationId}]\n`
      case 'text_delta':
        return event.text
      case 'step_start':
        return `[step #${event.stepIndex} ${event.stepType}] ...\n`
      case 'step_done':
        return `[step #${event.stepIndex} ${event.stepType}] done\n`
      case 'result':
        return `[result: ${event.status}]\n`
    }
  }

  /** Build the interactive resume command (`codex resume <id>`). */
  buildResumeCommand(
    conversationId: string,
    config: CodingHarnessEntryConfig,
  ): HarnessCommandSpec | null {
    if (!conversationId.trim()) return null
    return {
      bin: this.resolveBinary(config),
      args: ['resume', conversationId.trim()],
    }
  }
}
