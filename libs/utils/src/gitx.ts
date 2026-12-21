import { execFile, execFileSync } from 'node:child_process'
import { appendFile, readFile } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { promisify } from 'node:util'
import { stripHeadsPrefix } from './gitx-shared.js'

export * from './gitx-shared.js'

// Constants -------------------------------------------------------------------
const execFileAsync = promisify(execFile)

// Types -----------------------------------------------------------------------
/** A Git repository's local root, origin, and exclude file. */
export type GitRepository = { root: string; originUrl: string; excludePath: string }

/** User identity fields read from local Git configuration. */
export type LocalGitUserProfile = { name?: string | null; email?: string | null }

/** Whether a target branch already exists locally, on `origin`, or is brand new. */
export type GitBranchRefState = 'local' | 'remote' | 'new'

/** Injectable async command runner used by Git subprocess helpers. */
export type GitCommandRunner = (
  file: string,
  args: readonly string[],
) => Promise<{ readonly stdout: string; readonly stderr: string }>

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

/**
 * Return the checkout path of an existing Git worktree that currently has `branchName` checked out,
 * or `null` when no worktree holds that branch (or when `git` metadata is unavailable).
 */
export async function findExistingGitWorktreeForBranch(
  repoRoot: string,
  branchName: string,
  runCommand: GitCommandRunner = defaultGitCommandRunner,
): Promise<string | null> {
  const targetRef = `refs/heads/${stripHeadsPrefix(branchName)}`
  try {
    const { stdout } = await runCommand('git', ['-C', repoRoot, 'worktree', 'list', '--porcelain'])
    return parseWorktreePathForRef(stdout, targetRef)
  } catch {
    return null
  }
}

/**
 * Inspect `repoRoot` to determine whether `branchName` already exists as a local branch,
 * exists only on `origin/<branchName>`, or must be created as a new branch.
 */
export async function resolveGitBranchState(
  repoRoot: string,
  branchName: string,
  runCommand: GitCommandRunner = defaultGitCommandRunner,
): Promise<GitBranchRefState> {
  const clean = stripHeadsPrefix(branchName)
  if (await hasGitRef(runCommand, repoRoot, `refs/heads/${clean}`)) {
    return 'local'
  }
  if (await hasGitRef(runCommand, repoRoot, `refs/remotes/origin/${clean}`)) {
    return 'remote'
  }
  return 'new'
}

// Helpers ---------------------------------------------------------------------
async function defaultGitCommandRunner(
  file: string,
  args: readonly string[],
): Promise<{ readonly stdout: string; readonly stderr: string }> {
  const result = await execFileAsync(file, [...args], {
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
  })
  return {
    stdout: String(result.stdout ?? ''),
    stderr: String(result.stderr ?? ''),
  }
}

async function hasGitRef(
  runCommand: GitCommandRunner,
  repoRoot: string,
  ref: string,
): Promise<boolean> {
  try {
    const { stdout } = await runCommand('git', ['-C', repoRoot, 'show-ref', '--verify', ref])
    return stdout.trim().includes(ref)
  } catch {
    return false
  }
}

function parseWorktreePathForRef(porcelain: string, targetRef: string): string | null {
  let currentPath: string | null = null
  for (const rawLine of porcelain.split('\n')) {
    const line = rawLine.trim()
    if (!line) {
      currentPath = null
      continue
    }
    if (line.startsWith('worktree ')) {
      currentPath = line.slice('worktree '.length).trim()
    } else if (line.startsWith('branch ') && currentPath) {
      const ref = line.slice('branch '.length).trim()
      if (ref === targetRef) return currentPath
    }
  }
  return null
}

function runGit(cwd: string, args: string[]): string {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
  } catch (error) {
    throw new Error(`Cannot inspect Git repository (${args.join(' ')})`, {
      cause: error,
    })
  }
}
