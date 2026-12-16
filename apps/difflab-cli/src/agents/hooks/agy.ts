import { join } from 'node:path'
import { isObject, type JsonObject } from 'utils/fsx'
import {
  detectHarnessPresence,
  hookCommand,
  hookHome,
  matchDifflabHookCommand,
  readHookJsonConfig,
  writeAtomicJsonFile,
  type HarnessHookAdapter,
  type HarnessHookContext,
  type HarnessHookInspectResult,
  type HarnessHookInstallResult,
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

  async inspect(context = {}): Promise<HarnessHookInspectResult> {
    const file = this.configPath(context)
    const detected = await this.detect(context)
    if (!detected) {
      return { harness: 'agy', file, detected: false, status: 'not_detected' }
    }
    const read = await readHookJsonConfig(file)
    if (!read.ok) {
      return { harness: 'agy', file, detected: true, status: 'invalid', detail: read.detail }
    }
    const inspected = inspectAgyHooksObject(read.data, file)
    return { harness: 'agy', file, detected: true, ...inspected }
  },

  async install(context = {}): Promise<HarnessHookInstallResult> {
    const file = this.configPath(context)
    const detected = await this.detect(context)
    if (!detected) {
      return { harness: 'agy', file, detected: false, status: 'not_detected' }
    }
    const read = await readHookJsonConfig(file)
    if (!read.ok) {
      return {
        harness: 'agy',
        file,
        detected: true,
        status: 'skipped_invalid',
        detail: read.detail,
      }
    }
    const inspected = inspectAgyHooksObject(read.data, file)
    if (inspected.status === 'invalid') {
      return {
        harness: 'agy',
        file,
        detected: true,
        status: 'skipped_invalid',
        detail: inspected.detail,
      }
    }
    if (inspected.status === 'installed') {
      return { harness: 'agy', file, detected: true, status: 'existing' }
    }

    const updated = patchAgyHooksObject(read.data)
    try {
      await writeAtomicJsonFile(file, updated)
      return {
        harness: 'agy',
        file,
        detected: true,
        status: inspected.status === 'outdated' ? 'updated' : 'installed',
      }
    } catch (error) {
      return {
        harness: 'agy',
        file,
        detected: true,
        status: 'skipped_invalid',
        detail: error instanceof Error ? error.message : String(error),
      }
    }
  },
}

// Helpers ---------------------------------------------------------------------
function inspectAgyHooksObject(
  data: JsonObject,
  file: string,
): { status: 'missing' | 'installed' | 'outdated' | 'invalid'; detail?: string } {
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

export type { HarnessHookContext }
