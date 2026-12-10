// Types -----------------------------------------------------------------------
/** One renderable block inside a Markdown document (prose HTML, Mermaid diagram, or fenced code block). */
export type FileViewerMarkdownBlock =
  | { readonly kind: 'html'; readonly html: string }
  | { readonly kind: 'mermaid'; readonly code: string }
  | { readonly kind: 'code'; readonly language: string; readonly code: string }

/** One renderable document displayed by `FileViewer`. */
export type FileViewerDocument = {
  readonly relativePath: string
  readonly html?: string
  readonly blocks?: readonly FileViewerMarkdownBlock[]
  readonly rawText: string
}
