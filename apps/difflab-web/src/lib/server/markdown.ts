import { splitLeadingFrontmatter } from 'difflab-templates'
import { marked, type Token } from 'marked'
import sanitizeHtml from 'sanitize-html'
import type { UiMarkdownBlock } from '$lib/components/index.js'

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
/** Render untrusted Markdown to sanitized HTML safe for server-side rendering, omitting leading YAML frontmatter. */
export function renderSafeMarkdown(markdown: string): string {
  const { body } = splitLeadingFrontmatter(markdown)
  const rawHtml = marked.parse(body, { async: false }) as string
  return sanitizeHtml(rawHtml, SANITIZE_OPTIONS)
}

/** Parse Markdown into sanitized HTML prose chunks plus Mermaid and fenced code blocks for Helical UI rendering. */
export function renderSafeMarkdownBlocks(markdown: string): UiMarkdownBlock[] {
  const { body } = splitLeadingFrontmatter(markdown)
  const tokens = marked.lexer(body)
  const blocks: UiMarkdownBlock[] = []
  let proseTokens: Token[] = []

  const flushProse = () => {
    if (proseTokens.length === 0) return
    const list = Object.assign([...proseTokens], { links: tokens.links })
    const rawHtml = marked.parser(list)
    const sanitized = sanitizeHtml(rawHtml, SANITIZE_OPTIONS).trim()
    if (sanitized) {
      blocks.push({ kind: 'html', html: sanitized })
    }
    proseTokens = []
  }

  for (const token of tokens) {
    if (token.type === 'code') {
      flushProse()
      const lang = (token.lang ?? '').trim().toLowerCase()
      if (lang === 'mermaid') {
        blocks.push({ kind: 'mermaid', code: token.text })
      } else {
        blocks.push({ kind: 'code', language: lang || 'text', code: token.text })
      }
    } else {
      proseTokens.push(token)
    }
  }
  flushProse()
  return blocks
}
