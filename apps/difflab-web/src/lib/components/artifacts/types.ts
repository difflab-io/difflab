import type { GitForgeKind } from '@difflab/ui'

// Types -----------------------------------------------------------------------
/** Precomputed repository display metadata for artifact rows and detail headers. */
export type UiArtifactRepoDisplay = {
  readonly workspacePrefix: string | null
  readonly forge: GitForgeKind
  readonly displayName: string
}

/** Minimal artifact list item rendered in the contextual left sidebar. */
export type UiArtifactItem = {
  readonly id: string
  readonly kind: 'plan' | 'flow' | 'review' | 'explore'
  readonly repoSlug: string
  readonly rawRepoSlug?: string
  readonly workspaceKey?: string
  readonly repoDisplay: UiArtifactRepoDisplay | null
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
