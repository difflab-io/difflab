import { canonicalGitUrl } from './canonical-git-url.js'
import { GitInspectionError } from './types.js'

// API -------------------------------------------------------------------------
/** Returns a filesystem-safe stable slug for a canonical repository URL. */
export function repositorySlug(url: string): string {
  try {
    const parsed = new URL(canonicalGitUrl(url))
    return `${parsed.hostname}--${parsed.pathname.slice(1).replaceAll('/', '--')}`
  } catch (error) {
    if (error instanceof GitInspectionError) throw error
    throw new GitInspectionError(`Git origin does not identify a repository: ${url}`, {
      cause: error,
    })
  }
}
