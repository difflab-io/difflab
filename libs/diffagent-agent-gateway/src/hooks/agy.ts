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

// Constants -------------------------------------------------------------------
const AGY_HOOK_TIMEOUT_SECONDS = 10

// API -------------------------------------------------------------------------
/** Native hook adapter for Antigravity CLI (`~/.gemini/config/hooks.json`). */
export const agyHookAdapter: HarnessHookAdapter = {
  id: 'agy',
  kind: 'shell_hook',

  configPath(context) {
    return join(hookHome(context), '.gemini', 'config', 'hooks.json')
  },

  async detect(context) {
    const home = hookHome(context)
    return detectHarnessPresence(
      [join(home, '.gemini', 'antigravity-cli'), join(home, '.gemini', 'config')],
      ['agy'],
      context.env,
    )
  },

  async inspect(context) {
    const file = this.configPath(context)
    return inspectJsonHookFile('agy', file, await this.detect(context), (data, path) =>
      inspectAgyHooksObject(data, path, context.target),
    )
  },

  async install(context) {
    const file = this.configPath(context)
    return installJsonHookFile(
      'agy',
      file,
      await this.detect(context),
      (data, path) => inspectAgyHooksObject(data, path, context.target),
      (data) => patchAgyHooksObject(data, context.target),
    )
  },
}

// Helpers ---------------------------------------------------------------------
function inspectAgyHooksObject(
  data: JsonObject,
  file: string,
  target: HarnessHookTarget,
): JsonHookObjectInspection {
  const hookKey = target.id
  const entry = data[hookKey]
  if (entry === undefined) return { status: 'missing' }
  if (!isObject(entry)) {
    return { status: 'invalid', detail: `"${hookKey}" in ${file} must be a JSON object` }
  }
  const stop = entry.Stop
  if (stop === undefined) return { status: 'missing' }
  if (!Array.isArray(stop)) {
    return { status: 'invalid', detail: `"${hookKey}.Stop" in ${file} must be an array` }
  }

  let hasLegacy = false
  for (const item of stop) {
    if (!isObject(item)) continue
    const match = matchHookCommand(item.command, target, 'agy')
    if (match === 'exact') return { status: 'installed' }
    if (match === 'legacy') hasLegacy = true
  }
  return hasLegacy
    ? { status: 'outdated', detail: `Legacy hook command in ${file}` }
    : { status: 'missing' }
}

function patchAgyHooksObject(data: JsonObject, target: HarnessHookTarget): JsonObject {
  const hookKey = target.id
  const existingEntry = isObject(data[hookKey]) ? data[hookKey] : {}
  const existingStop = Array.isArray(existingEntry.Stop) ? existingEntry.Stop : []
  const command = buildHookCommand(target, 'agy')

  let replacedLegacy = false
  const nextStop = existingStop.map((item) => {
    if (isObject(item) && matchHookCommand(item.command, target, 'agy') === 'legacy') {
      replacedLegacy = true
      return { ...item, type: 'command', command, timeout: AGY_HOOK_TIMEOUT_SECONDS }
    }
    return item
  })

  if (!replacedLegacy) {
    nextStop.push({
      type: 'command',
      command,
      timeout: AGY_HOOK_TIMEOUT_SECONDS,
    })
  }

  return {
    ...data,
    [hookKey]: {
      ...existingEntry,
      Stop: nextStop,
    },
  }
}
