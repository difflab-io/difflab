import { realpathSync } from 'node:fs'
import { lstat, realpath, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { hasErrorCode } from './osx.js'

// API -------------------------------------------------------------------------
/** Resolve a file inside an existing cwd, without following symlinks within it. */
export async function resolvePath(cwd: string, path: string): Promise<string> {
  if (!isAbsolute(cwd)) throw new Error('cwd must be an absolute path to an existing directory')
  if (!path.trim() || isAbsolute(path))
    throw new Error('path must be a non-empty relative file path')

  const root = await realpath(cwd)
  if (!(await stat(root)).isDirectory()) throw new Error('cwd must be an existing directory')
  const file = resolve(root, path)
  const inside = relative(root, file)
  if (!inside || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
    throw new Error('path must name a file inside cwd; parent traversal outside cwd is not allowed')
  }

  let current = root
  for (const segment of inside.split(sep)) {
    current = join(current, segment)
    try {
      if ((await lstat(current)).isSymbolicLink()) {
        throw new Error(`Symlink paths are not allowed for files: ${current}`)
      }
    } catch (error) {
      if (hasErrorCode(error, 'ENOENT')) break
      throw error
    }
  }
  return file
}

/**
 * Resolve symlinks on `targetPath` synchronously, falling back to resolving the deepest
 * existing ancestor when trailing path segments do not exist yet.
 */
export function resolveRealpathSync(targetPath: string): string {
  const abs = resolve(targetPath)
  let current = abs
  const tail: string[] = []
  while (true) {
    try {
      const resolved = realpathSync(current)
      return tail.length > 0 ? join(resolved, ...tail.reverse()) : resolved
    } catch (error) {
      if (!hasErrorCode(error, 'ENOENT') && !hasErrorCode(error, 'ENOTDIR')) {
        throw error
      }
      const parent = resolve(current, '..')
      if (parent === current) return abs
      tail.push(basename(current))
      current = parent
    }
  }
}
