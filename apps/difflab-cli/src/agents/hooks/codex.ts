import { join } from 'node:path'
import { isObject, type JsonObject } from 'utils/fsx'
import {
  detectHarnessPresence,
  hookCommand,
  hookHome,
  inspectJsonHookFile,
  installJsonHookFile,
  matchDifflabHookCommand,
  type HarnessHookAdapter,
  type JsonHookObjectInspection,
} from './adapter.js'

// API -------------------------------------------------------------------------
/** Native usage hook adapter for Codex CLI (`~/.codex/hooks.json` `Stop`). */
export const codexHookAdapter: HarnessHookAdapter = {
  id: 'codex',
  kind: 'shell_hook',

  configPath(context = {}) {
    return join(hookHome(context), '.codex', 'hooks.json')
  },

  async detect(context = {}) {
    const home = hookHome(context)
    return detectHarnessPresence([join(home, '.codex')], ['codex'], context.env)
  },

  async inspect(context = {}) {
    const file = this.configPath(context)
    return inspectJsonHookFile('codex', file, await this.detect(context), inspectCodexHooks)
  },

  async install(context = {}) {
    const file = this.configPath(context)
    return installJsonHookFile(
      'codex',
      file,
      await this.detect(context),
      inspectCodexHooks,
      patchCodexHooks,
    )
  },
}

// Helpers ---------------------------------------------------------------------
function inspectCodexHooks(data: JsonObject, file: string): JsonHookObjectInspection {
  const hooks = data.hooks
  if (hooks === undefined) return { status: 'missing' }
  if (!isObject(hooks)) {
    return { status: 'invalid', detail: `"hooks" in ${file} must be a JSON object` }
  }
  const stop = hooks.Stop
  if (stop === undefined) return { status: 'missing' }
  if (!Array.isArray(stop)) {
    return { status: 'invalid', detail: `"hooks.Stop" in ${file} must be an array` }
  }

  let hasLegacy = false
  for (const group of stop) {
    if (!isObject(group) || !Array.isArray(group.hooks)) continue
    for (const handler of group.hooks) {
      if (!isObject(handler)) continue
      const match = matchDifflabHookCommand(handler.command, 'codex')
      if (match === 'exact') return { status: 'installed' }
      if (match === 'legacy') hasLegacy = true
    }
  }
  return hasLegacy
    ? { status: 'outdated', detail: `Legacy Difflab hook command in ${file}` }
    : { status: 'missing' }
}

function patchCodexHooks(data: JsonObject): JsonObject {
  const hooks = isObject(data.hooks) ? { ...data.hooks } : {}
  const existingStop = Array.isArray(hooks.Stop) ? hooks.Stop : []
  const command = hookCommand('codex')

  let replacedLegacy = false
  const nextStop = existingStop.map((group) => {
    if (!isObject(group) || !Array.isArray(group.hooks)) return group
    return {
      ...group,
      hooks: group.hooks.map((handler) => {
        if (isObject(handler) && matchDifflabHookCommand(handler.command, 'codex') === 'legacy') {
          replacedLegacy = true
          return { ...handler, type: 'command', command }
        }
        return handler
      }),
    }
  })

  if (!replacedLegacy) {
    nextStop.push({
      hooks: [{ type: 'command', command }],
    })
  }

  return {
    ...data,
    hooks: {
      ...hooks,
      Stop: nextStop,
    },
  }
}
