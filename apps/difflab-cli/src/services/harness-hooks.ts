import {
  buildHarnessHookDescriptor as buildGatewayHookDescriptor,
  HarnessHookManager,
  type HarnessHookDescriptor,
  type HarnessHookInspectResult,
  type HarnessHookInstallResult,
  type HarnessHookTarget,
} from 'diffagent-agent-gateway'
import type { SupportedHarness } from './metrics-hook.js'

// Constants -------------------------------------------------------------------
/** Difflab's hook registration target passed into `diffagent-agent-gateway`. */
export const DIFFLAB_HOOK_TARGET: HarnessHookTarget = {
  id: 'difflab-metrics',
  binary: 'difflab',
  binaryEnvVar: 'DIFFLAB_BIN',
  args: ['metrics', 'hook'],
  shimFilename: 'difflab-metrics.js',
  shimMarkerPrefix: '// difflab-metrics-hook:',
  shimVersion: 'v1',
}

// Types -----------------------------------------------------------------------
/** Context options for `HarnessHookService`. */
export type HarnessHookServiceOptions = {
  home?: string
  env?: NodeJS.ProcessEnv
}

export type { HarnessHookDescriptor, HarnessHookInspectResult, HarnessHookInstallResult }

// API -------------------------------------------------------------------------
/** Build the local hook or shim descriptor registered by `difflab init` / `difflab doctor --fix`. */
export function buildHarnessHookDescriptor(harness: SupportedHarness): HarnessHookDescriptor {
  return buildGatewayHookDescriptor(harness, DIFFLAB_HOOK_TARGET)
}

/** Fail-open, idempotent Difflab wrapper over `diffagent-agent-gateway`'s `HarnessHookManager`. */
export class HarnessHookService {
  private readonly manager: HarnessHookManager

  /** Construct a `HarnessHookService` bound to an optional home directory and environment. */
  constructor(options: HarnessHookServiceOptions = {}) {
    this.manager = HarnessHookManager.withOptions({
      target: DIFFLAB_HOOK_TARGET,
      home: options.home,
      env: options.env,
    })
  }

  /** Create a `HarnessHookService` instance with explicit context options. */
  static withOptions(options: HarnessHookServiceOptions = {}): HarnessHookService {
    return new HarnessHookService(options)
  }

  /** Inspect native usage hook status for all (or selected) supported harnesses without mutating disk. */
  async inspectAll(harnesses?: readonly SupportedHarness[]): Promise<HarnessHookInspectResult[]> {
    return this.manager.inspectAll(harnesses)
  }

  /** Idempotently install or upgrade native usage hooks for every detected harness (strictly fail-open). */
  async installDetected(
    harnesses?: readonly SupportedHarness[],
  ): Promise<HarnessHookInstallResult[]> {
    return this.manager.installDetected(harnesses)
  }
}
