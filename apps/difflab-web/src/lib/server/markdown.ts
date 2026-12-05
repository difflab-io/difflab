import { marked } from 'marked'
import sanitizeHtml from 'sanitize-html'

// Constants -------------------------------------------------------------------
const SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [
    ...sanitizeHtml.defaults.allowedTags,
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'img',
    'input',
    'del',
    'pre',
    'code',
    'table',
    'thead',
    'tbody',
    'tr',
    'th',
    'td',
  ],
  allowedAttributes: {
    ...sanitizeHtml.defaults.allowedAttributes,
    code: ['class'],
    input: ['type', 'checked', 'disabled'],
    a: ['href', 'name', 'target', 'rel'],
  },
}

// API -------------------------------------------------------------------------
/** Render untrusted Markdown to sanitized HTML safe for server-side rendering. */
export function renderSafeMarkdown(markdown: string): string {
  const rawHtml = marked.parse(markdown, { async: false }) as string
  return sanitizeHtml(rawHtml, SANITIZE_OPTIONS)
}
