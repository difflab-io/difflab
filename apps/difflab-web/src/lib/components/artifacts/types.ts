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

/** One renderable block inside a Markdown document (prose HTML, Mermaid diagram, or fenced code block). */
export type UiMarkdownBlock =
  | { readonly kind: 'html'; readonly html: string }
  | { readonly kind: 'mermaid'; readonly code: string }
  | { readonly kind: 'code'; readonly language: string; readonly code: string }

/** One rendered file inside a read-only artifact detail panel. */
export type UiArtifactFile = {
  readonly relativePath: string
  readonly html?: string
  readonly blocks?: readonly UiMarkdownBlock[]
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
  readonly files?: ReadonlyArray<UiArtifactFile> | Promise<ReadonlyArray<UiArtifactFile>>
  readonly emptyMessage: string
}
