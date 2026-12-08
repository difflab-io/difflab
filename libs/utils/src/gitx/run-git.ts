import { execFileSync } from 'node:child_process'
import { GitInspectionError } from './types.js'

// API -------------------------------------------------------------------------
/** Executes a git subcommand inside `cwd` and returns trimmed stdout. */
export function runGit(cwd: string, args: string[]): string {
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
