import { join } from 'node:path'
import { isObject, type JsonObject } from 'utils/fsx'
import { detectHarnessPresence } from '../harness.js'
import {
  buildHookCommand,
  hookHome,
  inspectJsonHookFile,
  installJsonHookFile,
  matchHookCommand,
  type HarnessHookAdapter,
  type HarnessHookTarget,
  type JsonHookObjectInspection,
} from './adapter.js'

// API -------------------------------------------------------------------------
/** Native hook adapter for Codex CLI (`~/.codex/hooks.json` `Stop`). */
export const codexHookAdapter: HarnessHookAdapter = {
  id: 'codex',
  kind: 'shell_hook',

  configPath(context) {
    return join(hookHome(context), '.codex', 'hooks.json')
  },

  async detect(context) {
    const home = hookHome(context)
    return detectHarnessPresence([join(home, '.codex')], ['codex'], context.env)
  },

  async inspect(context) {
    const file = this.configPath(context)
    return inspectJsonHookFile('codex', file, await this.detect(context), (data, path) =>
      inspectCodexHooks(data, path, context.target),
    )
  },

  async install(context) {
    const file = this.configPath(context)
    return installJsonHookFile(
      'codex',
      file,
      await this.detect(context),
      (data, path) => inspectCodexHooks(data, path, context.target),
      (data) => patchCodexHooks(data, context.target),
    )
  },
}

// Helpers ---------------------------------------------------------------------
function inspectCodexHooks(
  data: JsonObject,
  file: string,
  target: HarnessHookTarget,
): JsonHookObjectInspection {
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
      const match = matchHookCommand(handler.command, target, 'codex')
      if (match === 'exact') return { status: 'installed' }
      if (match === 'legacy') hasLegacy = true
    }
  }
  return hasLegacy
    ? { status: 'outdated', detail: `Legacy hook command in ${file}` }
    : { status: 'missing' }
}

function patchCodexHooks(data: JsonObject, target: HarnessHookTarget): JsonObject {
  const hooks = isObject(data.hooks) ? { ...data.hooks } : {}
  const existingStop = Array.isArray(hooks.Stop) ? hooks.Stop : []
  const command = buildHookCommand(target, 'codex')

  let replacedLegacy = false
  const nextStop = existingStop.map((group) => {
    if (!isObject(group) || !Array.isArray(group.hooks)) return group
    return {
      ...group,
      hooks: group.hooks.map((handler) => {
        if (isObject(handler) && matchHookCommand(handler.command, target, 'codex') === 'legacy') {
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
