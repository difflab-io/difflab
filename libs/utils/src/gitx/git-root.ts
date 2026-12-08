import { runGit } from './run-git.js'

// API -------------------------------------------------------------------------
/** Returns the absolute top-level directory of the Git repository containing cwd. */
export function gitRoot(cwd: string): string {
  return runGit(cwd, ['rev-parse', '--show-toplevel'])
}
