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

// Constants -------------------------------------------------------------------
const CLAUDE_HOOK_EVENTS = ['Stop', 'SessionEnd'] as const

// API -------------------------------------------------------------------------
/** Native usage hook adapter for Claude Code (`~/.claude/settings.json` `Stop` and `SessionEnd`). */
export const claudeCodeHookAdapter: HarnessHookAdapter = {
  id: 'claude-code',
  kind: 'shell_hook',

  configPath(context = {}) {
    return join(hookHome(context), '.claude', 'settings.json')
  },

  async detect(context = {}) {
    const home = hookHome(context)
    return detectHarnessPresence(
      [join(home, '.claude'), join(home, '.claude.json')],
      ['claude'],
      context.env,
    )
  },

  async inspect(context = {}): Promise<HarnessHookInspectResult> {
    const file = this.configPath(context)
    const detected = await this.detect(context)
    if (!detected) {
      return { harness: 'claude-code', file, detected: false, status: 'not_detected' }
    }
    const read = await readHookJsonConfig(file)
    if (!read.ok) {
      return {
        harness: 'claude-code',
        file,
        detected: true,
        status: 'invalid',
        detail: read.detail,
      }
    }
    const inspected = inspectGroupedHooks(read.data, file)
    return { harness: 'claude-code', file, detected: true, ...inspected }
  },

  async install(context = {}): Promise<HarnessHookInstallResult> {
    const file = this.configPath(context)
    const detected = await this.detect(context)
    if (!detected) {
      return { harness: 'claude-code', file, detected: false, status: 'not_detected' }
    }
    const read = await readHookJsonConfig(file)
    if (!read.ok) {
      return {
        harness: 'claude-code',
        file,
        detected: true,
        status: 'skipped_invalid',
        detail: read.detail,
      }
    }
    const inspected = inspectGroupedHooks(read.data, file)
    if (inspected.status === 'invalid') {
      return {
        harness: 'claude-code',
        file,
        detected: true,
        status: 'skipped_invalid',
        detail: inspected.detail,
      }
    }
    if (inspected.status === 'installed') {
      return { harness: 'claude-code', file, detected: true, status: 'existing' }
    }

    const updated = patchGroupedHooks(read.data)
    try {
      await writeAtomicJsonFile(file, updated)
      return {
        harness: 'claude-code',
        file,
        detected: true,
        status: inspected.status === 'outdated' ? 'updated' : 'installed',
      }
    } catch (error) {
      return {
        harness: 'claude-code',
        file,
        detected: true,
        status: 'skipped_invalid',
        detail: error instanceof Error ? error.message : String(error),
      }
    }
  },
}

// Helpers ---------------------------------------------------------------------
function inspectGroupedHooks(
  data: JsonObject,
  file: string,
): { status: 'missing' | 'installed' | 'outdated' | 'invalid'; detail?: string } {
  const hooks = data.hooks
  if (hooks === undefined) return { status: 'missing' }
  if (!isObject(hooks)) {
    return { status: 'invalid', detail: `"hooks" in ${file} must be a JSON object` }
  }

  let exactCount = 0
  let legacyCount = 0

  for (const eventName of CLAUDE_HOOK_EVENTS) {
    const list = hooks[eventName]
    if (list === undefined) continue
    if (!Array.isArray(list)) {
      return { status: 'invalid', detail: `"hooks.${eventName}" in ${file} must be an array` }
    }
    const status = inspectEventGroupArray(list)
    if (status === 'exact') exactCount += 1
    else if (status === 'legacy') legacyCount += 1
  }

  if (exactCount === CLAUDE_HOOK_EVENTS.length) return { status: 'installed' }
  if (exactCount > 0 || legacyCount > 0) {
    return {
      status: 'outdated',
      detail: `Claude Code hooks in ${file} are incomplete or use a legacy command`,
    }
  }
  return { status: 'missing' }
}

function inspectEventGroupArray(groups: unknown[]): 'exact' | 'legacy' | 'missing' {
  let hasLegacy = false
  for (const group of groups) {
    if (!isObject(group) || !Array.isArray(group.hooks)) continue
    for (const handler of group.hooks) {
      if (!isObject(handler)) continue
      const match = matchDifflabHookCommand(handler.command, 'claude-code')
      if (match === 'exact') return 'exact'
      if (match === 'legacy') hasLegacy = true
    }
  }
  return hasLegacy ? 'legacy' : 'missing'
}

function patchGroupedHooks(data: JsonObject): JsonObject {
  const hooks = isObject(data.hooks) ? { ...data.hooks } : {}
  const command = hookCommand('claude-code')

  for (const eventName of CLAUDE_HOOK_EVENTS) {
    const existingList = Array.isArray(hooks[eventName]) ? hooks[eventName] : []
    const status = inspectEventGroupArray(existingList)
    if (status === 'exact') continue

    if (status === 'legacy') {
      hooks[eventName] = existingList.map((group) => {
        if (!isObject(group) || !Array.isArray(group.hooks)) return group
        return {
          ...group,
          hooks: group.hooks.map((handler) => {
            if (
              isObject(handler) &&
              matchDifflabHookCommand(handler.command, 'claude-code') === 'legacy'
            ) {
              return { ...handler, type: 'command', command }
            }
            return handler
          }),
        }
      })
    } else {
      hooks[eventName] = [
        ...existingList,
        {
          hooks: [{ type: 'command', command }],
        },
      ]
    }
  }

  return {
    ...data,
    hooks,
  }
}
