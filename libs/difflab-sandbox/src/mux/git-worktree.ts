import type { MuxCommandRunner } from './adapter.js'

// Types -----------------------------------------------------------------------
/** Whether a target branch already exists locally, on `origin`, or is brand new. */
export type GitBranchRefState = 'local' | 'remote' | 'new'

// API -------------------------------------------------------------------------
/**
 * Return the checkout path of an existing Git worktree that currently has `branchName` checked out,
 * or `null` when no worktree holds that branch (or when `git` metadata is unavailable).
 */
export async function findExistingGitWorktreeForBranch(
  runCommand: MuxCommandRunner,
  repoRoot: string,
  branchName: string,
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
  runCommand: MuxCommandRunner,
  repoRoot: string,
  branchName: string,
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

/** Strip a leading `refs/heads/` prefix if present. */
export function stripHeadsPrefix(branchName: string): string {
  return branchName.trim().replace(/^refs\/heads\//, '')
}

// Helpers ---------------------------------------------------------------------
async function hasGitRef(
  runCommand: MuxCommandRunner,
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
