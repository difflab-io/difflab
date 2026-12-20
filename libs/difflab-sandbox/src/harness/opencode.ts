import { defineCodingHarnessAdapter } from '../core/harness.js'

// API -------------------------------------------------------------------------
/** OpenCode CLI (`opencode`) harness adapter. */
export const openCodeHarnessAdapter = defineCodingHarnessAdapter({
  kind: 'opencode',
  defaultBinary: 'opencode',

  buildExecCommand(input, bin) {
    const args: string[] = ['run']
    if (input.config.outputFormat === 'json' || input.config.outputFormat === 'stream-json') {
      args.push('--format', 'json')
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
  },

  formatDisplayEvent(event) {
    if (event.type === 'init') return `[session: ${event.conversationId}]\n`
    if (event.type === 'text_delta') return event.text
    if (event.type === 'result') return `[result: ${event.status}]\n`
    return null
  },
})
