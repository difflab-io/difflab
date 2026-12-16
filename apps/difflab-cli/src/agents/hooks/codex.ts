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
  type HarnessHookInspectResult,
  type HarnessHookInstallResult,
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

  async inspect(context = {}): Promise<HarnessHookInspectResult> {
    const file = this.configPath(context)
    const detected = await this.detect(context)
    if (!detected) {
      return { harness: 'codex', file, detected: false, status: 'not_detected' }
    }
    const read = await readHookJsonConfig(file)
    if (!read.ok) {
      return { harness: 'codex', file, detected: true, status: 'invalid', detail: read.detail }
    }
    const inspected = inspectCodexHooks(read.data, file)
    return { harness: 'codex', file, detected: true, ...inspected }
  },

  async install(context = {}): Promise<HarnessHookInstallResult> {
    const file = this.configPath(context)
    const detected = await this.detect(context)
    if (!detected) {
      return { harness: 'codex', file, detected: false, status: 'not_detected' }
    }
    const read = await readHookJsonConfig(file)
    if (!read.ok) {
      return {
        harness: 'codex',
        file,
        detected: true,
        status: 'skipped_invalid',
        detail: read.detail,
      }
    }
    const inspected = inspectCodexHooks(read.data, file)
    if (inspected.status === 'invalid') {
      return {
        harness: 'codex',
        file,
        detected: true,
        status: 'skipped_invalid',
        detail: inspected.detail,
      }
    }
    if (inspected.status === 'installed') {
      return { harness: 'codex', file, detected: true, status: 'existing' }
    }

    const updated = patchCodexHooks(read.data)
    try {
      await writeAtomicJsonFile(file, updated)
      return {
        harness: 'codex',
        file,
        detected: true,
        status: inspected.status === 'outdated' ? 'updated' : 'installed',
      }
    } catch (error) {
      return {
        harness: 'codex',
        file,
        detected: true,
        status: 'skipped_invalid',
        detail: error instanceof Error ? error.message : String(error),
      }
    }
  },
}

// Helpers ---------------------------------------------------------------------
function inspectCodexHooks(
  data: JsonObject,
  file: string,
): { status: 'missing' | 'installed' | 'outdated' | 'invalid'; detail?: string } {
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
