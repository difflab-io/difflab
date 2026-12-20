import { spawnSync } from 'node:child_process'
import {
  DEFAULT_HARNESS_ENTRIES,
  defineCodingHarnessAdapter,
  HARNESS_AUTO_ORDER,
  type CodingHarnessAdapter,
  type CodingHarnessAdapterDefinition,
  type CodingHarnessEntryConfig,
  type CodingHarnessesConfig,
  type CodingHarnessKind,
  type HarnessCommandSpec,
  type HarnessExecInput,
  type HarnessModelUsage,
  type HarnessPostRunMode,
  type HarnessResultUsage,
  type HarnessStreamEvent,
  type ResolvedHarnessKind,
} from '../core/harness.js'
import { agyHarnessAdapter } from './agy.js'
import { claudeHarnessAdapter } from './claude.js'
import { codexHarnessAdapter } from './codex.js'
import { cursorHarnessAdapter } from './cursor.js'
import { openCodeHarnessAdapter } from './opencode.js'
import { piHarnessAdapter } from './pi.js'

// Constants -------------------------------------------------------------------
const HARNESS_ADAPTERS: Record<ResolvedHarnessKind, CodingHarnessAdapter> = {
  agy: agyHarnessAdapter,
  claude: claudeHarnessAdapter,
  codex: codexHarnessAdapter,
  opencode: openCodeHarnessAdapter,
  pi: piHarnessAdapter,
  cursor: cursorHarnessAdapter,
}

// API -------------------------------------------------------------------------
export {
  agyHarnessAdapter,
  claudeHarnessAdapter,
  codexHarnessAdapter,
  cursorHarnessAdapter,
  DEFAULT_HARNESS_ENTRIES,
  defineCodingHarnessAdapter,
  HARNESS_AUTO_ORDER,
  openCodeHarnessAdapter,
  piHarnessAdapter,
  type CodingHarnessAdapter,
  type CodingHarnessAdapterDefinition,
  type CodingHarnessEntryConfig,
  type CodingHarnessesConfig,
  type CodingHarnessKind,
  type HarnessCommandSpec,
  type HarnessExecInput,
  type HarnessModelUsage,
  type HarnessPostRunMode,
  type HarnessResultUsage,
  type HarnessStreamEvent,
  type ResolvedHarnessKind,
}

/** Return the concrete `CodingHarnessAdapter` for `kind`. */
export function getHarnessAdapter(kind: ResolvedHarnessKind): CodingHarnessAdapter {
  return HARNESS_ADAPTERS[kind]
}

/** Resolve the effective configuration for `kind` by merging `DEFAULT_HARNESS_ENTRIES` with user overrides. */
export function resolveHarnessEntryConfig(
  kind: ResolvedHarnessKind,
  harnesses?: CodingHarnessesConfig,
): CodingHarnessEntryConfig {
  const base = DEFAULT_HARNESS_ENTRIES[kind]
  const override = harnesses?.[kind]
  if (!override) return base
  return {
    ...base,
    ...override,
    binary: override.binary ?? base.binary,
    extraArgs: override.extraArgs ?? base.extraArgs,
  }
}

/** Resolve `preferred` (or `'auto'`) to a concrete harness kind by probing `PATH` in `HARNESS_AUTO_ORDER`. */
export function resolveHarnessKind(
  preferred: CodingHarnessKind,
  harnesses: CodingHarnessesConfig,
  isBinaryAvailable: (bin: string) => boolean = defaultBinaryCheck,
): ResolvedHarnessKind {
  if (preferred !== 'auto') return preferred
  if (harnesses.default !== 'auto') return harnesses.default
  for (const candidate of HARNESS_AUTO_ORDER) {
    const adapter = getHarnessAdapter(candidate)
    const entry = resolveHarnessEntryConfig(candidate, harnesses)
    const bin = adapter.resolveBinary(entry)
    if (isBinaryAvailable(bin)) {
      return candidate
    }
  }
  return 'agy'
}

/** Build the standard `/difflab-flow go <flowName>` prompt text with optional extra instructions. */
export function buildFlowPrompt(flowName: string, prompt?: string): string {
  const header = `/difflab-flow go ${flowName}`
  const trimmed = prompt?.trim()
  return trimmed ? `${header}\n\n${trimmed}` : header
}

// Helpers ---------------------------------------------------------------------
function defaultBinaryCheck(bin: string): boolean {
  try {
    const res = spawnSync('which', [bin], { stdio: 'ignore' })
    return res.status === 0
  } catch {
    return false
  }
}
