import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { lstatOrNull, statOrNull } from 'utils/fsx'

// Constants -------------------------------------------------------------------
/** Canonical coding-agent harnesses supported by `diffagent-agent-gateway`. */
export const SUPPORTED_HARNESSES = [
  'agy',
  'claude-code',
  'codex',
  'cursor',
  'opencode',
  'pi',
] as const

const HARNESS_ALIASES: Readonly<Record<string, HarnessId>> = {
  agy: 'agy',
  antigravity: 'agy',
  claude: 'claude-code',
  'claude-code': 'claude-code',
  claude_code: 'claude-code',
  codex: 'codex',
  cursor: 'cursor',
  opencode: 'opencode',
  pi: 'pi',
}

// Types -----------------------------------------------------------------------
/** Supported canonical coding-agent harness identifier. */
export type HarnessId = (typeof SUPPORTED_HARNESSES)[number]

// API -------------------------------------------------------------------------
/** Normalize a harness identifier or legacy alias (such as `claude`) to its canonical `HarnessId`. */
export function normalizeHarnessId(raw: string): HarnessId | null {
  const key = raw.trim().toLowerCase()
  if (!key) return null
  return Object.hasOwn(HARNESS_ALIASES, key) ? HARNESS_ALIASES[key]! : null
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
