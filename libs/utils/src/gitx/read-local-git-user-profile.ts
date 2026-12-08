import { execFileSync } from 'node:child_process'
import type { LocalGitUserProfile } from './types.js'

// API -------------------------------------------------------------------------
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
