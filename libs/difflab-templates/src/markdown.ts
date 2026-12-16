// Constants -------------------------------------------------------------------
const FRONTMATTER_BLOCK_PATTERN = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/
const FRONTMATTER_LINE_PATTERN = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/
const TEMPLATE_CURLY_PLACEHOLDER = /^\{\{[\s\S]*\}\}$/
const SPLIT_CURLY_PLACEHOLDER = /^\{\s*\{\s*[^}]+\s*\}\s*\}$/
const TEMPLATE_BRACKET_PLACEHOLDER = /^\[[^\]()]+\]$/
const SENTINEL_EMPTY_VALUES = new Set(['none', 'unknown', 'n/a', 'na', '—', '-', 'null'])
const URL_PATTERN = /https?:\/\/[^\s"'`)>,]+/i

// Types -----------------------------------------------------------------------
/** Result of splitting an optional leading `---` frontmatter block from a Markdown body. */
export type FrontmatterSplitResult = {
  hasFrontmatter: boolean
  frontmatter: Record<string, string>
  body: string
}

/** Basic H1 heading title and optional `Status` metadata extracted from Markdown. */
export type ArtifactMarkdownMeta = {
  title: string
  status: string | null
}

// API -------------------------------------------------------------------------
/** Split an optional leading key-value YAML frontmatter block (`--- ... ---`) from a Markdown document. */
export function splitLeadingFrontmatter(content: string): FrontmatterSplitResult {
  const match = FRONTMATTER_BLOCK_PATTERN.exec(content)
  if (!match) {
    return { hasFrontmatter: false, frontmatter: {}, body: content }
  }
  const block = match[1] ?? ''
  const frontmatter: Record<string, string> = {}
  for (const rawLine of block.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const pair = FRONTMATTER_LINE_PATTERN.exec(line)
    if (!pair) continue
    const key = pair[1]
    const rawValue = (pair[2] ?? '').trim()
    if (!key) continue
    frontmatter[key] = unquoteScalar(rawValue)
  }
  return {
    hasFrontmatter: true,
    frontmatter,
    body: content.slice(match[0].length),
  }
}

/** Return true when a raw value is an unfilled template token (`{{...}}`, `{ { ... } }`, or `[...]`). */
export function isTemplatePlaceholder(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return true
  return (
    TEMPLATE_CURLY_PLACEHOLDER.test(trimmed) ||
    SPLIT_CURLY_PLACEHOLDER.test(trimmed) ||
    TEMPLATE_BRACKET_PLACEHOLDER.test(trimmed)
  )
}

/** Trim template text and return `null` when empty or an unfilled template placeholder token. */
export function cleanTemplateText(raw: string | null | undefined): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed || isTemplatePlaceholder(trimmed)) return null
  return trimmed
}

/**
 * Trim an optional metadata field and return `null` for empty values, unfilled template placeholders,
 * or explicit absence sentinels (`none`, `unknown`, `n/a`, `—`, `-`, `null`).
 */
export function cleanOptionalValue(raw: string | null | undefined): string | null {
  const cleaned = cleanTemplateText(raw)
  if (!cleaned) return null
  const unquoted = unquoteScalar(cleaned).trim()
  if (!unquoted || isTemplatePlaceholder(unquoted)) return null
  if (SENTINEL_EMPTY_VALUES.has(unquoted.toLowerCase())) return null
  return unquoted
}

/** Extract the first H1 title and optional `- **Status:**` metadata line from a Markdown document. */
export function parseArtifactMarkdownMeta(
  content: string,
  fallbackTitle: string,
): ArtifactMarkdownMeta {
  const { body } = splitLeadingFrontmatter(content)
  const titleMatch = /^#\s+(.+)$/m.exec(body)
  const statusMatch = /^-\s+\*\*Status:\*\*\s*(.+)$/im.exec(body)
  return {
    title: titleMatch?.[1]?.trim() || fallbackTitle,
    status: statusMatch?.[1]?.trim() || null,
  }
}

/** Extract the raw value of a bullet metadata line (`- **<Label>:** <value>`), ignoring frontmatter. */
export function extractMetadataField(content: string, label: string): string | null {
  const { body } = splitLeadingFrontmatter(content)
  const escaped = escapeRegExp(label)
  const pattern = new RegExp(`^-\\s+\\*\\*${escaped}:\\*\\*\\s*(.+)$`, 'im')
  const match = pattern.exec(body)
  return match?.[1]?.trim() ?? null
}

/** Extract the body of a level-2 Markdown section (`## <heading>`) up to the next `##` heading or EOF. */
export function extractMarkdownSection(content: string, heading: string): string | null {
  const { body } = splitLeadingFrontmatter(content)
  const escaped = escapeRegExp(heading)
  const pattern = new RegExp(
    `^##\\s+${escaped}\\s*\\r?\\n([\\s\\S]*?)(?=^##\\s+|$(?![\\s\\S]))`,
    'im',
  )
  const match = pattern.exec(body)
  return match ? (match[1] ?? '').trim() : null
}

/** Extract non-placeholder top-level Markdown bullet items (`- <text>`) from a section string. */
export function extractBulletItems(section: string | null | undefined): string[] {
  if (!section) return []
  const items: string[] = []
  for (const line of section.split(/\r?\n/)) {
    const match = /^-\s+(.+)$/.exec(line.trim())
    if (!match?.[1]) continue
    const cleaned = cleanOptionalValue(match[1])
    if (cleaned) items.push(cleaned)
  }
  return items
}

/** Extract the first `http://` or `https://` URL from text, or `null` if absent. */
export function extractFirstUrl(raw: string | null | undefined): string | null {
  if (!raw) return null
  const match = URL_PATTERN.exec(raw)
  return match?.[0] ?? null
}

// Helpers ---------------------------------------------------------------------
function unquoteScalar(value: string): string {
  if (
    value.length >= 2 &&
    ((value.startsWith("'") && value.endsWith("'")) ||
      (value.startsWith('"') && value.endsWith('"')))
  ) {
    return value.slice(1, -1)
  }
  return value
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
