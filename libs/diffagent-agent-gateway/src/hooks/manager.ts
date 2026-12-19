import type { HarnessId } from '../harness.js'
import {
  buildHookCommand,
  type HarnessHookAdapter,
  type HarnessHookContext,
  type HarnessHookInspectResult,
  type HarnessHookInstallResult,
  type HarnessHookTarget,
} from './adapter.js'
import { agyHookAdapter } from './agy.js'
import { claudeCodeHookAdapter } from './claude-code.js'
import { codexHookAdapter } from './codex.js'
import { cursorHookAdapter } from './cursor.js'
import { buildOpenCodeShimContent, opencodeHookAdapter } from './opencode.js'
import { buildPiShimContent, piHookAdapter } from './pi.js'

// Constants -------------------------------------------------------------------
/** Registry mapping each supported coding harness to its native hook adapter. */
export const harnessHookAdapters: Readonly<Record<HarnessId, HarnessHookAdapter>> = {
  agy: agyHookAdapter,
  'claude-code': claudeCodeHookAdapter,
  codex: codexHookAdapter,
  cursor: cursorHookAdapter,
  opencode: opencodeHookAdapter,
  pi: piHookAdapter,
}

// Types -----------------------------------------------------------------------
/** Declarative hook or local ESM shim descriptor for a supported coding harness. */
export type HarnessHookDescriptor = {
  harness: HarnessId
  kind: 'shell_hook' | 'local_shim'
  command: string
  shimContent?: string
}

// API -------------------------------------------------------------------------
/** Look up the native hook adapter for one supported harness. */
export function getHarnessHookAdapter(harness: HarnessId): HarnessHookAdapter {
  return harnessHookAdapters[harness]
}

/** Return native hook adapters for all (or a selected subset of) supported harnesses. */
export function listHarnessHookAdapters(harnesses?: readonly HarnessId[]): HarnessHookAdapter[] {
  const keys = harnesses ?? (Object.keys(harnessHookAdapters) as HarnessId[])
  return keys.map((key) => harnessHookAdapters[key])
}

/** Build the declarative hook or local ESM shim descriptor for `harness` and `target`. */
export function buildHarnessHookDescriptor(
  harness: HarnessId,
  target: HarnessHookTarget,
): HarnessHookDescriptor {
  const command = buildHookCommand(target, harness)
  if (harness === 'opencode') {
    return {
      harness,
      kind: 'local_shim',
      command,
      shimContent: buildOpenCodeShimContent(target),
    }
  }
  if (harness === 'pi') {
    return {
      harness,
      kind: 'local_shim',
      command,
      shimContent: buildPiShimContent(target),
    }
  }
  return {
    harness,
    kind: 'shell_hook',
    command,
  }
}

/** Fail-open, idempotent orchestrator for inspecting and installing native per-harness hooks. */
export class HarnessHookManager {
  private readonly context: HarnessHookContext

  /** Construct a `HarnessHookManager` bound to a target hook spec, home directory, and environment. */
  constructor(context: HarnessHookContext) {
    this.context = context
  }

  /** Create a `HarnessHookManager` instance with explicit context options. */
  static withOptions(context: HarnessHookContext): HarnessHookManager {
    return new HarnessHookManager(context)
  }

  /** Build the declarative hook or shim descriptor for `harness` using this manager's target. */
  buildDescriptor(harness: HarnessId): HarnessHookDescriptor {
    return buildHarnessHookDescriptor(harness, this.context.target)
  }

  /** Inspect native hook status for all (or selected) supported harnesses without mutating disk. */
  async inspectAll(harnesses?: readonly HarnessId[]): Promise<HarnessHookInspectResult[]> {
    const adapters = listHarnessHookAdapters(harnesses)
    const results: HarnessHookInspectResult[] = []
    for (const adapter of adapters) {
      try {
        results.push(await adapter.inspect(this.context))
      } catch (error) {
        results.push({
          harness: adapter.id,
          file: adapter.configPath(this.context),
          detected: true,
          status: 'invalid',
          detail: error instanceof Error ? error.message : String(error),
        })
      }
    }
    return results
  }

  /** Idempotently install or upgrade native hooks for every detected harness (strictly fail-open). */
  async installDetected(harnesses?: readonly HarnessId[]): Promise<HarnessHookInstallResult[]> {
    const adapters = listHarnessHookAdapters(harnesses)
    const results: HarnessHookInstallResult[] = []
    for (const adapter of adapters) {
      try {
        results.push(await adapter.install(this.context))
      } catch (error) {
        results.push({
          harness: adapter.id,
          file: adapter.configPath(this.context),
          detected: true,
          status: 'skipped_invalid',
          detail: error instanceof Error ? error.message : String(error),
        })
      }
    }
    return results
  }
}
