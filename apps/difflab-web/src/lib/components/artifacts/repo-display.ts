import { parseRepoRemote, type GitForgeKind } from '@difflab/ui'

// Types -----------------------------------------------------------------------
/** Parsed repository badge metadata for artifact list rows and detail headers. */
export type FormattedRepoDisplay = {
  readonly workspacePrefix: string | null
  readonly forge: GitForgeKind
  readonly displayName: string
}

// API -------------------------------------------------------------------------
/** Format a workspace-prefixed or raw repository slug into a forge icon kind and `owner/repo` label. */
export function formatRepoDisplay(raw: string | null | undefined): FormattedRepoDisplay | null {
  if (!raw?.trim()) return null
  const slashIdx = raw.indexOf(' / ')
  const workspacePrefix = slashIdx >= 0 ? raw.slice(0, slashIdx).trim() : null
  const slugPart = slashIdx >= 0 ? raw.slice(slashIdx + 3).trim() : raw.trim()
  const parsed = parseRepoRemote(null, slugPart)
  return {
    workspacePrefix,
    forge: parsed.forge,
    displayName: parsed.displayName,
  }
}
