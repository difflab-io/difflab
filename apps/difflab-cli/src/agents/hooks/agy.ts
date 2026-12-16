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

// Constants -------------------------------------------------------------------
const AGY_HOOK_KEY = 'difflab-metrics'
const AGY_HOOK_TIMEOUT_SECONDS = 10

// API -------------------------------------------------------------------------
/** Native usage hook adapter for Antigravity CLI (`~/.gemini/config/hooks.json`). */
export const agyHookAdapter: HarnessHookAdapter = {
  id: 'agy',
  kind: 'shell_hook',

  configPath(context = {}) {
    return join(hookHome(context), '.gemini', 'config', 'hooks.json')
  },

  async detect(context = {}) {
    const home = hookHome(context)
    return detectHarnessPresence(
      [join(home, '.gemini', 'antigravity-cli'), join(home, '.gemini', 'config')],
      ['agy'],
      context.env,
    )
  },

  async inspect(context = {}) {
    const file = this.configPath(context)
    return inspectJsonHookFile('agy', file, await this.detect(context), inspectAgyHooksObject)
  },

  async install(context = {}) {
    const file = this.configPath(context)
    return installJsonHookFile(
      'agy',
      file,
      await this.detect(context),
      inspectAgyHooksObject,
      patchAgyHooksObject,
    )
  },
}

// Helpers ---------------------------------------------------------------------
function inspectAgyHooksObject(data: JsonObject, file: string): JsonHookObjectInspection {
  const entry = data[AGY_HOOK_KEY]
  if (entry === undefined) return { status: 'missing' }
  if (!isObject(entry)) {
    return { status: 'invalid', detail: `"${AGY_HOOK_KEY}" in ${file} must be a JSON object` }
  }
  const stop = entry.Stop
  if (stop === undefined) return { status: 'missing' }
  if (!Array.isArray(stop)) {
    return { status: 'invalid', detail: `"${AGY_HOOK_KEY}.Stop" in ${file} must be an array` }
  }

  let hasLegacy = false
  for (const item of stop) {
    if (!isObject(item)) continue
    const match = matchDifflabHookCommand(item.command, 'agy')
    if (match === 'exact') return { status: 'installed' }
    if (match === 'legacy') hasLegacy = true
  }
  return hasLegacy
    ? { status: 'outdated', detail: `Legacy Difflab hook command in ${file}` }
    : { status: 'missing' }
}

function patchAgyHooksObject(data: JsonObject): JsonObject {
  const existingEntry = isObject(data[AGY_HOOK_KEY]) ? data[AGY_HOOK_KEY] : {}
  const existingStop = Array.isArray(existingEntry.Stop) ? existingEntry.Stop : []
  const command = hookCommand('agy')

  let replacedLegacy = false
  const nextStop = existingStop.map((item) => {
    if (isObject(item) && matchDifflabHookCommand(item.command, 'agy') === 'legacy') {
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
    [AGY_HOOK_KEY]: {
      ...existingEntry,
      Stop: nextStop,
    },
  }
}
