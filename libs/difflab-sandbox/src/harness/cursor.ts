import { defineCodingHarnessAdapter } from '../core/harness.js'

// API -------------------------------------------------------------------------
/** Cursor Agent CLI (`cursor-agent`) harness adapter. */
export const cursorHarnessAdapter = defineCodingHarnessAdapter({
  kind: 'cursor',
  defaultBinary: 'cursor-agent',

  buildExecCommand(input, bin) {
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
    return { bin, args }
  },

  parseStreamLine(line) {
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
  },

  formatDisplayEvent(event) {
    if (event.type === 'init') return `[session: ${event.conversationId}]\n`
    if (event.type === 'text_delta') return event.text
    if (event.type === 'result') return `[result: ${event.status}]\n`
    return null
  },
})
