import { execFileSync } from 'node:child_process'
import { appendFile, readFile } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { GitInspectionError } from './client/gitx.js'

export * from './client/gitx.js'

// Types -----------------------------------------------------------------------
/** A Git repository's local root, origin, and exclude file. */
export type GitRepository = { root: string; originUrl: string; excludePath: string }

/** User identity fields read from local Git configuration. */
export type LocalGitUserProfile = { name?: string | null; email?: string | null }

// API -------------------------------------------------------------------------
/** Returns the absolute top-level directory of the Git repository containing cwd. */
export function gitRoot(cwd: string): string {
  return runGit(cwd, ['rev-parse', '--show-toplevel'])
}

/** Discovers the repository metadata needed by project integrations. */
export function discoverGitRepository(cwd: string): GitRepository {
  const root = gitRoot(cwd)
  const exclude = runGit(root, ['rev-parse', '--git-path', 'info/exclude'])
  return {
    root,
    originUrl: runGit(root, ['remote', 'get-url', 'origin']),
    excludePath: isAbsolute(exclude) ? exclude : resolve(root, exclude),
  }
}

/** Adds an entry to a Git excludes file once, preserving its newline style. */
export async function addPathToGitExcludes(path: string, entry: string): Promise<void> {
  let existing = ''
  try {
    existing = await readFile(path, 'utf8')
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
  }
  if (existing.split(/\r?\n/).includes(entry)) return
  const newline = existing.includes('\r\n') ? '\r\n' : '\n'
  const separator = existing && !existing.endsWith('\n') && !existing.endsWith('\r') ? newline : ''
  await appendFile(path, `${separator}${entry}${newline}`, { mode: 0o600 })
}

/** Reads `user.name` and `user.email` from the local Git configuration, returning nulls when unset. */
export function readLocalGitUserProfile(): LocalGitUserProfile {
  const readGitConfig = (key: string): string | null => {
    try {
      const value = execFileSync('git', ['config', '--get', key], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim()
      return value || null
    } catch {
      return null
    }
  }
  return {
    name: readGitConfig('user.name'),
    email: readGitConfig('user.email'),
  }
}

// Helpers ---------------------------------------------------------------------
function runGit(cwd: string, args: string[]): string {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
  } catch (error) {
    throw new GitInspectionError(`Cannot inspect Git repository (${args.join(' ')})`, {
      cause: error,
    })
  }
}
