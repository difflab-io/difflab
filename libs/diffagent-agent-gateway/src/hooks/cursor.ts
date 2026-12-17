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
/** Native hook adapter for Cursor (`~/.cursor/hooks.json` `version: 1`, `hooks.stop`). */
export const cursorHookAdapter: HarnessHookAdapter = {
  id: 'cursor',
  kind: 'shell_hook',

  configPath(context) {
    return join(hookHome(context), '.cursor', 'hooks.json')
  },

  async detect(context) {
    const home = hookHome(context)
    return detectHarnessPresence([join(home, '.cursor')], ['cursor', 'cursor-agent'], context.env)
  },

  async inspect(context) {
    const file = this.configPath(context)
    return inspectJsonHookFile('cursor', file, await this.detect(context), (data, path) =>
      inspectCursorHooks(data, path, context.target),
    )
  },

  async install(context) {
    const file = this.configPath(context)
    return installJsonHookFile(
      'cursor',
      file,
      await this.detect(context),
      (data, path) => inspectCursorHooks(data, path, context.target),
      (data) => patchCursorHooks(data, context.target),
    )
  },
}

// Helpers ---------------------------------------------------------------------
function inspectCursorHooks(
  data: JsonObject,
  file: string,
  target: HarnessHookTarget,
): JsonHookObjectInspection {
  const hooks = data.hooks
  if (hooks === undefined) return { status: 'missing' }
  if (!isObject(hooks)) {
    return { status: 'invalid', detail: `"hooks" in ${file} must be a JSON object` }
  }
  const stop = hooks.stop
  if (stop === undefined) return { status: 'missing' }
  if (!Array.isArray(stop)) {
    return { status: 'invalid', detail: `"hooks.stop" in ${file} must be an array` }
  }

  let hasLegacy = false
  for (const entry of stop) {
    if (!isObject(entry)) continue
    const match = matchHookCommand(entry.command, target, 'cursor')
    if (match === 'exact') return { status: 'installed' }
    if (match === 'legacy') hasLegacy = true
  }
  return hasLegacy
    ? { status: 'outdated', detail: `Legacy hook command in ${file}` }
    : { status: 'missing' }
}

function patchCursorHooks(data: JsonObject, target: HarnessHookTarget): JsonObject {
  const hooks = isObject(data.hooks) ? { ...data.hooks } : {}
  const existingStop = Array.isArray(hooks.stop) ? hooks.stop : []
  const command = buildHookCommand(target, 'cursor')

  let replacedLegacy = false
  const nextStop = existingStop.map((entry) => {
    if (isObject(entry) && matchHookCommand(entry.command, target, 'cursor') === 'legacy') {
      replacedLegacy = true
      return { ...entry, command }
    }
    return entry
  })

  if (!replacedLegacy) {
    nextStop.push({ command })
  }

  return {
    version: typeof data.version === 'number' ? data.version : 1,
    ...data,
    hooks: {
      ...hooks,
      stop: nextStop,
    },
  }
}
