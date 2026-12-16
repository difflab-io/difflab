import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { hasErrorCode } from './osx.js'
import { resolvePath } from './pathx.js'

// Types -----------------------------------------------------------------------
export type JsonObject = Record<string, unknown>

// API -------------------------------------------------------------------------
export async function lstatOrNull(file: string) {
  try {
    return await lstat(file)
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) return null
    throw error
  }
}

/** Stat a path (following symlinks), returning `null` only on `ENOENT` or `ENOTDIR`. */
export async function statOrNull(file: string) {
  try {
    return await stat(file)
  } catch (error) {
    if (isNotFoundError(error)) return null
    throw error
  }
}

/** Ensure directories exist for a relative file path inside an existing root. */
export async function ensurePathDirsExist(path: string, cwd = process.cwd()): Promise<string> {
  const file = await resolvePath(cwd, path)
  await mkdir(dirname(file), { recursive: true })
  // Recheck the path after creating parents in case one became a symlink.
  return resolvePath(cwd, path)
}

export function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export async function readJsonFile(file: string): Promise<JsonObject> {
  try {
    if ((await lstat(file)).isSymbolicLink()) throw new Error(`JSON file at ${file} is a symlink`)
    const parsed: unknown = JSON.parse(await readFile(file, 'utf8'))
    if (!isObject(parsed)) throw new Error('root must be a JSON object')
    return parsed
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) return {}
    throw error
  }
}

export async function patchJsonToFile(
  file: string,
  patch: (value: JsonObject) => JsonObject,
): Promise<void> {
  const updated = patch(await readJsonFile(file))
  await mkdir(dirname(file), { recursive: true })
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    await writeFile(temp, `${JSON.stringify(updated, null, 2)}\n`, { flag: 'wx', mode: 0o600 })
    await rename(temp, file)
  } finally {
    await rm(temp, { force: true })
  }
}

/** Read directory entries, returning `[]` only on `ENOENT` or `ENOTDIR` and rethrowing other errors. */
export async function readdirOrEmpty(dirPath: string): Promise<string[]> {
  try {
    return await readdir(dirPath)
  } catch (error) {
    if (isNotFoundError(error)) return []
    throw error
  }
}

/** Return `true` when `targetPath` exists and resolves to a directory, `false` on `ENOENT`/`ENOTDIR`. */
export async function isDirectory(targetPath: string): Promise<boolean> {
  const info = await statOrNull(targetPath)
  return info?.isDirectory() ?? false
}

/** Read a UTF-8 text file, returning `null` only on `ENOENT` or `ENOTDIR` and rethrowing other errors. */
export async function readTextOrNull(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf8')
  } catch (error) {
    if (isNotFoundError(error)) return null
    throw error
  }
}

// Helpers ---------------------------------------------------------------------
function isNotFoundError(error: unknown): boolean {
  return hasErrorCode(error, 'ENOENT') || hasErrorCode(error, 'ENOTDIR')
}
