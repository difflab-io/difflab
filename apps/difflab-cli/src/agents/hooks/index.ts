import type { SupportedHarness } from '../../services/metrics-hook.js'
import type { HarnessHookAdapter } from './adapter.js'
import { agyHookAdapter } from './agy.js'
import { claudeCodeHookAdapter } from './claude-code.js'
import { codexHookAdapter } from './codex.js'
import { cursorHookAdapter } from './cursor.js'
import { opencodeHookAdapter } from './opencode.js'
import { piHookAdapter } from './pi.js'

// Constants -------------------------------------------------------------------
/** Registry mapping each supported coding harness to its native usage hook adapter. */
export const harnessHookAdapters: Readonly<Record<SupportedHarness, HarnessHookAdapter>> = {
  agy: agyHookAdapter,
  'claude-code': claudeCodeHookAdapter,
  codex: codexHookAdapter,
  cursor: cursorHookAdapter,
  opencode: opencodeHookAdapter,
  pi: piHookAdapter,
}

// API -------------------------------------------------------------------------
/** Look up the native hook adapter for one supported harness. */
export function getHarnessHookAdapter(harness: SupportedHarness): HarnessHookAdapter {
  return harnessHookAdapters[harness]
}

/** Return native hook adapters for all (or a selected subset of) supported harnesses. */
export function listHarnessHookAdapters(
  harnesses?: readonly SupportedHarness[],
): HarnessHookAdapter[] {
  const keys = harnesses ?? (Object.keys(harnessHookAdapters) as SupportedHarness[])
  return keys.map((key) => harnessHookAdapters[key])
}

export * from './adapter.js'
export { agyHookAdapter } from './agy.js'
export { claudeCodeHookAdapter } from './claude-code.js'
export { codexHookAdapter } from './codex.js'
export { cursorHookAdapter } from './cursor.js'
export { buildOpenCodeShimContent, opencodeHookAdapter } from './opencode.js'
export { buildPiShimContent, piHookAdapter } from './pi.js'
