import { isAbsolute, resolve } from 'node:path'
import { gitRoot } from './git-root.js'
import { runGit } from './run-git.js'
import type { GitRepository } from './types.js'

// API -------------------------------------------------------------------------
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
