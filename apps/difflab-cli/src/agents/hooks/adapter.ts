import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { access, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { delimiter, dirname, join } from 'node:path'
import { isObject, lstatOrNull, statOrNull, type JsonObject } from 'utils/fsx'
import { resolveHomeDirectory } from 'utils/osx'
import { normalizeHarnessId, type SupportedHarness } from '../../services/metrics-hook.js'

// Constants -------------------------------------------------------------------
/** Marker prefix embedded in auto-generated local harness shims for versioned inspection. */
export const SHIM_MARKER_PREFIX = '// difflab-metrics-hook:'

/** Current version header embedded in auto-generated local harness shims. */
export const SHIM_HEADER = `${SHIM_MARKER_PREFIX} v1`

const DIFFLAB_HOOK_CMD_PATTERN = /\bdifflab\s+metrics\s+hook\b.*--harness\s+([a-z0-9_-]+)/i

// Types -----------------------------------------------------------------------
/** Context passed when detecting, inspecting, or installing a native harness usage hook. */
export type HarnessHookContext = {
  home?: string
  env?: NodeJS.ProcessEnv
}

/** Read-only inspection status for one harness usage hook. */
export type HarnessHookInspectStatus =
  'not_detected' | 'missing' | 'installed' | 'outdated' | 'invalid'

/** Outcome of an idempotent install/repair operation for one harness usage hook. */
export type HarnessHookInstallStatus =
  'not_detected' | 'installed' | 'existing' | 'updated' | 'skipped_invalid'

/** Structured result returned by `HarnessHookAdapter.inspect`. */
export type HarnessHookInspectResult = {
  harness: SupportedHarness
  file: string
  detected: boolean
  status: HarnessHookInspectStatus
  detail?: string
}

/** Structured result returned by `HarnessHookAdapter.install`. */
export type HarnessHookInstallResult = {
  harness: SupportedHarness
  file: string
  detected: boolean
  status: HarnessHookInstallStatus
  detail?: string
}

/** Per-harness adapter owning detection, non-mutating inspection, and idempotent hook installation. */
export interface HarnessHookAdapter {
  readonly id: SupportedHarness
  readonly kind: 'shell_hook' | 'local_shim'
  configPath(context?: HarnessHookContext): string
  detect(context?: HarnessHookContext): Promise<boolean>
  inspect(context?: HarnessHookContext): Promise<HarnessHookInspectResult>
  install(context?: HarnessHookContext): Promise<HarnessHookInstallResult>
}

/** Result of inspecting a parsed JSON hook config object. */
export type JsonHookObjectInspection = {
  status: 'missing' | 'installed' | 'outdated' | 'invalid'
  detail?: string
}

/** Safe result of reading an existing JSON hook configuration file. */
export type ReadHookJsonResult =
  { ok: true; exists: boolean; data: JsonObject } | { ok: false; detail: string }

// API -------------------------------------------------------------------------
/** Resolve the home directory for harness hook config files. */
export function hookHome(context: HarnessHookContext = {}): string {
  if (context.home) return resolveHomeDirectory(context.home)
  const envHome = context.env?.HOME
  return resolveHomeDirectory(envHome || undefined)
}

/** Build the canonical shell command executed by native harness hooks. */
export function hookCommand(harness: SupportedHarness): string {
  return `difflab metrics hook --harness ${harness}`
}

/** Classify whether a command string matches the exact or legacy Difflab metrics hook for `harness`. */
export function matchDifflabHookCommand(
  command: unknown,
  harness: SupportedHarness,
): 'exact' | 'legacy' | false {
  if (typeof command !== 'string') return false
  const trimmed = command.trim()
  if (trimmed === hookCommand(harness)) return 'exact'
  const match = DIFFLAB_HOOK_CMD_PATTERN.exec(trimmed)
  if (!match?.[1]) return false
  return normalizeHarnessId(match[1]) === harness ? 'legacy' : false
}

/**
 * Detect whether a coding harness is installed on the host by checking known config paths
 * or executable binaries on `PATH` without spawning interactive CLI processes.
 */
export async function detectHarnessPresence(
  configPaths: readonly string[],
  binaries: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  for (const path of configPaths) {
    if ((await lstatOrNull(path)) !== null) return true
  }
  const pathVar = env.PATH ?? ''
  if (!pathVar) return false
  const dirs = pathVar.split(delimiter).filter(Boolean)
  const exts = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : ['']
  for (const dir of dirs) {
    for (const bin of binaries) {
      for (const ext of exts) {
        if (await isExecutableFile(join(dir, `${bin}${ext}`))) {
          return true
        }
      }
    }
  }
  return false
}

/** Safely read and validate a JSON hook config file without modifying it or following symlinks. */
export async function readHookJsonConfig(file: string): Promise<ReadHookJsonResult> {
  try {
    const info = await lstatOrNull(file)
    if (!info) return { ok: true, exists: false, data: {} }
    if (info.isSymbolicLink()) {
      return { ok: false, detail: `Refusing to modify symlinked config file: ${file}` }
    }
    if (!info.isFile()) {
      return { ok: false, detail: `Expected regular JSON file at ${file}` }
    }
    const raw = await readFile(file, 'utf8')
    if (!raw.trim()) return { ok: true, exists: true, data: {} }
    const parsed: unknown = JSON.parse(raw)
    if (!isObject(parsed)) {
      return { ok: false, detail: `Invalid JSON root (expected object) at ${file}` }
    }
    return { ok: true, exists: true, data: parsed }
  } catch (error) {
    return {
      ok: false,
      detail: `Failed to read JSON config at ${file}: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
}

/** Atomically write a JSON object to `file`, creating parent directories and rejecting symlinks. */
export async function writeAtomicJsonFile(file: string, data: JsonObject): Promise<void> {
  await writeAtomicTextFile(file, `${JSON.stringify(data, null, 2)}\n`)
}

/** Atomically write a UTF-8 text file, creating parent directories and rejecting symlinks or directories. */
export async function writeAtomicTextFile(file: string, content: string): Promise<void> {
  const existing = await lstatOrNull(file)
  if (existing?.isSymbolicLink()) {
    throw new Error(`Refusing to overwrite symlink: ${file}`)
  }
  if (existing && !existing.isFile()) {
    throw new Error(`Refusing to overwrite non-file path: ${file}`)
  }
  await mkdir(dirname(file), { recursive: true })
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    await writeFile(temp, content, { flag: 'wx', mode: 0o600 })
    await rename(temp, file)
  } finally {
    await rm(temp, { force: true })
  }
}

/** Inspect a JSON-backed native hook config file using a harness-specific object inspector. */
export async function inspectJsonHookFile(
  harness: SupportedHarness,
  file: string,
  detected: boolean,
  inspectObject: (data: JsonObject, file: string) => JsonHookObjectInspection,
): Promise<HarnessHookInspectResult> {
  if (!detected) {
    return { harness, file, detected: false, status: 'not_detected' }
  }
  const read = await readHookJsonConfig(file)
  if (!read.ok) {
    return { harness, file, detected: true, status: 'invalid', detail: read.detail }
  }
  return { harness, file, detected: true, ...inspectObject(read.data, file) }
}

/** Idempotently install or upgrade a JSON-backed native hook config file without clobbering invalid files. */
export async function installJsonHookFile(
  harness: SupportedHarness,
  file: string,
  detected: boolean,
  inspectObject: (data: JsonObject, file: string) => JsonHookObjectInspection,
  patchObject: (data: JsonObject) => JsonObject,
): Promise<HarnessHookInstallResult> {
  if (!detected) {
    return { harness, file, detected: false, status: 'not_detected' }
  }
  const read = await readHookJsonConfig(file)
  if (!read.ok) {
    return { harness, file, detected: true, status: 'skipped_invalid', detail: read.detail }
  }
  const inspected = inspectObject(read.data, file)
  if (inspected.status === 'invalid') {
    return {
      harness,
      file,
      detected: true,
      status: 'skipped_invalid',
      detail: inspected.detail,
    }
  }
  if (inspected.status === 'installed') {
    return { harness, file, detected: true, status: 'existing' }
  }
  try {
    await writeAtomicJsonFile(file, patchObject(read.data))
    return {
      harness,
      file,
      detected: true,
      status: inspected.status === 'outdated' ? 'updated' : 'installed',
    }
  } catch (error) {
    return {
      harness,
      file,
      detected: true,
      status: 'skipped_invalid',
      detail: error instanceof Error ? error.message : String(error),
    }
  }
}

/** Inspect a local ESM plugin/extension shim file for a detected harness. */
export async function inspectShimFile(
  harness: SupportedHarness,
  file: string,
  detected: boolean,
  expectedContent: string,
): Promise<HarnessHookInspectResult> {
  if (!detected) {
    return { harness, file, detected: false, status: 'not_detected' }
  }
  try {
    const info = await lstatOrNull(file)
    if (!info) return { harness, file, detected: true, status: 'missing' }
    if (info.isSymbolicLink()) {
      return {
        harness,
        file,
        detected: true,
        status: 'invalid',
        detail: `Refusing to modify symlinked shim: ${file}`,
      }
    }
    if (!info.isFile()) {
      return {
        harness,
        file,
        detected: true,
        status: 'invalid',
        detail: `Expected regular file at ${file}`,
      }
    }
    const content = await readFile(file, 'utf8')
    if (content === expectedContent) {
      return { harness, file, detected: true, status: 'installed' }
    }
    if (content.includes(SHIM_MARKER_PREFIX) || content.includes('difflab metrics hook')) {
      return {
        harness,
        file,
        detected: true,
        status: 'outdated',
        detail: `Outdated Difflab metrics shim at ${file}`,
      }
    }
    return {
      harness,
      file,
      detected: true,
      status: 'invalid',
      detail: `Existing custom file at ${file} is not managed by Difflab`,
    }
  } catch (error) {
    return {
      harness,
      file,
      detected: true,
      status: 'invalid',
      detail: error instanceof Error ? error.message : String(error),
    }
  }
}

/** Idempotently install or upgrade a local ESM plugin/extension shim file without clobbering custom files. */
export async function installShimFile(
  harness: SupportedHarness,
  file: string,
  detected: boolean,
  expectedContent: string,
): Promise<HarnessHookInstallResult> {
  const inspected = await inspectShimFile(harness, file, detected, expectedContent)
  if (inspected.status === 'not_detected') {
    return { harness, file, detected: false, status: 'not_detected' }
  }
  if (inspected.status === 'installed') {
    return { harness, file, detected: true, status: 'existing' }
  }
  if (inspected.status === 'invalid') {
    return {
      harness,
      file,
      detected: true,
      status: 'skipped_invalid',
      detail: inspected.detail,
    }
  }
  try {
    await writeAtomicTextFile(file, expectedContent)
    return {
      harness,
      file,
      detected: true,
      status: inspected.status === 'outdated' ? 'updated' : 'installed',
    }
  } catch (error) {
    return {
      harness,
      file,
      detected: true,
      status: 'skipped_invalid',
      detail: error instanceof Error ? error.message : String(error),
    }
  }
}

// Helpers ---------------------------------------------------------------------
async function isExecutableFile(filePath: string): Promise<boolean> {
  try {
    const info = await statOrNull(filePath)
    if (!info || !info.isFile()) return false
    await access(filePath, constants.X_OK)
    return true
  } catch {
    return false
  }
}
