import { defineCodingHarnessAdapter } from '../core/harness.js'

// API -------------------------------------------------------------------------
/** OpenAI Codex CLI (`codex`) harness adapter with `codex exec --json` parsing and `codex resume` handoff. */
export const codexHarnessAdapter = defineCodingHarnessAdapter({
  kind: 'codex',
  defaultBinary: 'codex',

  buildExecCommand(input, bin) {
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
    return { bin, args }
  },

  parseStreamLine(line) {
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
  },

  formatDisplayEvent(event) {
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
  },

  buildResumeCommand(conversationId, _config, bin) {
    return { bin, args: ['resume', conversationId] }
  },
})
