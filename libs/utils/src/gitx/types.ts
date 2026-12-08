// Types -----------------------------------------------------------------------
/** A Git repository's local root, origin, and exclude file. */
export type GitRepository = { root: string; originUrl: string; excludePath: string }

/** User identity fields read from local Git configuration. */
export type LocalGitUserProfile = { name?: string | null; email?: string | null }

/** Recognized Git forge kinds for repository icon rendering. */
export type GitForgeKind = 'github' | 'gitlab' | 'bitbucket' | 'codeberg' | 'git'

/** Parsed display metadata derived from a repository remote URL and slug. */
export type ParsedRepoRemote = {
  readonly forge: GitForgeKind
  readonly host: string
  readonly displayName: string
  readonly webUrl: string | null
}

/** An error raised when Git metadata cannot be inspected or is invalid. */
export class GitInspectionError extends Error {
  /** Creates a Git inspection error with an optional underlying cause. */
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'GitInspectionError'
  }
}
