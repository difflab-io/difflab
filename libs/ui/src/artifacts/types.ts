// Types -----------------------------------------------------------------------
/** Minimal artifact list item rendered in the contextual left sidebar. */
export type UiArtifactItem = {
  readonly id: string
  readonly kind: 'plan' | 'flow' | 'review' | 'explore'
  readonly repoSlug: string
  readonly slug: string
  readonly title: string
  readonly status: string | null
  readonly createdByUserId: string | null
  readonly updatedAt: string
  readonly href: string
}

/** One rendered file inside a read-only artifact detail panel. */
export type UiArtifactFile = {
  readonly relativePath: string
  readonly html?: string
  readonly rawText: string
}

/** Props for `ArtifactView`. */
export type ArtifactViewProps = {
  readonly heading: string
  readonly mode: 'local' | 'cloud'
  readonly authorFilter: 'mine' | 'all'
  readonly mineHref: string
  readonly allHref: string
  readonly items: UiArtifactItem[]
  readonly selectedId: string | null
  readonly selectedTitle?: string | null
  readonly selectedStatus?: string | null
  readonly selectedRepoSlug?: string | null
  readonly files?: UiArtifactFile[]
  readonly emptyMessage: string
}
