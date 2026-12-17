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
const CLAUDE_HOOK_EVENTS = ['Stop', 'SessionEnd'] as const

// API -------------------------------------------------------------------------
/** Native hook adapter for Claude Code (`~/.claude/settings.json` `Stop` and `SessionEnd`). */
export const claudeCodeHookAdapter: HarnessHookAdapter = {
  id: 'claude-code',
  kind: 'shell_hook',

  configPath(context) {
    return join(hookHome(context), '.claude', 'settings.json')
  },

  async detect(context) {
    const home = hookHome(context)
    return detectHarnessPresence(
      [join(home, '.claude'), join(home, '.claude.json')],
      ['claude'],
      context.env,
    )
  },

  async inspect(context) {
    const file = this.configPath(context)
    return inspectJsonHookFile('claude-code', file, await this.detect(context), (data, path) =>
      inspectGroupedHooks(data, path, context.target),
    )
  },

  async install(context) {
    const file = this.configPath(context)
    return installJsonHookFile(
      'claude-code',
      file,
      await this.detect(context),
      (data, path) => inspectGroupedHooks(data, path, context.target),
      (data) => patchGroupedHooks(data, context.target),
    )
  },
}

// Helpers ---------------------------------------------------------------------
function inspectGroupedHooks(
  data: JsonObject,
  file: string,
  target: HarnessHookTarget,
): JsonHookObjectInspection {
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
    const status = inspectEventGroupArray(list, target)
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

function inspectEventGroupArray(
  groups: unknown[],
  target: HarnessHookTarget,
): 'exact' | 'legacy' | 'missing' {
  let hasLegacy = false
  for (const group of groups) {
    if (!isObject(group) || !Array.isArray(group.hooks)) continue
    for (const handler of group.hooks) {
      if (!isObject(handler)) continue
      const match = matchHookCommand(handler.command, target, 'claude-code')
      if (match === 'exact') return 'exact'
      if (match === 'legacy') hasLegacy = true
    }
  }
  return hasLegacy ? 'legacy' : 'missing'
}

function patchGroupedHooks(data: JsonObject, target: HarnessHookTarget): JsonObject {
  const hooks = isObject(data.hooks) ? { ...data.hooks } : {}
  const command = buildHookCommand(target, 'claude-code')

  for (const eventName of CLAUDE_HOOK_EVENTS) {
    const existingList = Array.isArray(hooks[eventName]) ? hooks[eventName] : []
    const status = inspectEventGroupArray(existingList, target)
    if (status === 'exact') continue

    if (status === 'legacy') {
      hooks[eventName] = existingList.map((group) => {
        if (!isObject(group) || !Array.isArray(group.hooks)) return group
        return {
          ...group,
          hooks: group.hooks.map((handler) => {
            if (
              isObject(handler) &&
              matchHookCommand(handler.command, target, 'claude-code') === 'legacy'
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
