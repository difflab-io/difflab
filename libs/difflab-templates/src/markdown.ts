import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import { z } from 'zod'

// Constants -------------------------------------------------------------------
const FRONTMATTER_BLOCK_PATTERN = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/
const EMPTY_FRONTMATTER_PATTERN = /^---[ \t]*\r?\n---[ \t]*(?:\r?\n|$)/
const TEMPLATE_CURLY_PLACEHOLDER = /\{\{[^}]+\}\}/
const SPLIT_CURLY_PLACEHOLDER = /^\{\s*\{\s*[^}]+\s*\}\s*\}$/
const TEMPLATE_BRACKET_PLACEHOLDER = /^\[[^\]()]+\]$/
const SENTINEL_EMPTY_VALUES = new Set(['none', 'unknown', 'n/a', 'na', '—', '-', 'null'])
const URL_PATTERN = /https?:\/\/[^\s"'`)>,]+/i

// Types -----------------------------------------------------------------------
/** Result of splitting an optional leading `---` YAML frontmatter block from a Markdown body. */
export type FrontmatterSplitResult = {
  hasFrontmatter: boolean
  rawFrontmatter: Record<string, unknown> | null
  frontmatter: Record<string, string>
  frontmatterError: string | null
  body: string
}

/** Basic H1 heading title and optional `Status` metadata extracted from Markdown or frontmatter. */
export type ArtifactMarkdownMeta = {
  title: string
  status: string | null
}

// API -------------------------------------------------------------------------
/** Split and parse an optional leading YAML frontmatter block (`--- ... ---`) from a Markdown document. */
export function splitLeadingFrontmatter(content: string): FrontmatterSplitResult {
  const emptyMatch = EMPTY_FRONTMATTER_PATTERN.exec(content)
  if (emptyMatch) {
    return {
      hasFrontmatter: true,
      rawFrontmatter: {},
      frontmatter: {},
      frontmatterError: null,
      body: content.slice(emptyMatch[0].length),
    }
  }

  const match = FRONTMATTER_BLOCK_PATTERN.exec(content)
  if (!match) {
    return {
      hasFrontmatter: false,
      rawFrontmatter: null,
      frontmatter: {},
      frontmatterError: null,
      body: content,
    }
  }

  const block = match[1] ?? ''
  const body = content.slice(match[0].length)

  try {
    const parsed: unknown = parseYaml(block)
    if (parsed === null || parsed === undefined) {
      return {
        hasFrontmatter: true,
        rawFrontmatter: {},
        frontmatter: {},
        frontmatterError: null,
        body,
      }
    }
    if (typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        hasFrontmatter: true,
        rawFrontmatter: null,
        frontmatter: {},
        frontmatterError: 'Frontmatter must be a YAML mapping',
        body,
      }
    }

    const rawFrontmatter = parsed as Record<string, unknown>
    const frontmatter: Record<string, string> = {}
    for (const [key, value] of Object.entries(rawFrontmatter)) {
      const scalar = stringifyFrontmatterScalar(value)
      if (scalar !== null) {
        frontmatter[key] = scalar
      }
    }

    return {
      hasFrontmatter: true,
      rawFrontmatter,
      frontmatter,
      frontmatterError: null,
      body,
    }
  } catch (error) {
    return {
      hasFrontmatter: true,
      rawFrontmatter: null,
      frontmatter: {},
      frontmatterError: error instanceof Error ? error.message : String(error),
      body,
    }
  }
}

/** Combined result of splitting a Markdown document and validating its leading YAML frontmatter once. */
export type ParsedLeadingFrontmatter<TFrontmatter> = {
  split: FrontmatterSplitResult
  frontmatter: TFrontmatter | null
}

/**
 * Split a Markdown document and validate its leading YAML frontmatter once against a Zod schema.
 * Returns `frontmatter: null` when frontmatter is absent, malformed YAML, or fails validation.
 */
export function parseLeadingFrontmatter<TSchema extends z.ZodType>(
  content: string,
  schema: TSchema,
): ParsedLeadingFrontmatter<z.infer<TSchema>> {
  const split = splitLeadingFrontmatter(content)
  if (!split.rawFrontmatter) {
    return { split, frontmatter: null }
  }
  const parsed = schema.safeParse(split.rawFrontmatter)
  return {
    split,
    frontmatter: parsed.success ? parsed.data : null,
  }
}

/**
 * Parse and validate a document's leading YAML frontmatter block against a Zod schema.
 * Returns `null` when frontmatter is absent, malformed YAML, or fails schema validation.
 */
export function parseFrontmatter<TSchema extends z.ZodType>(
  content: string,
  schema: TSchema,
): z.infer<TSchema> | null {
  return parseLeadingFrontmatter(content, schema).frontmatter
}

/** Zod field parser normalizing a frontmatter scalar into trimmed text or `null` for placeholders. */
export const frontmatterTextSchema = z
  .unknown()
  .optional()
  .transform((value): string | null => cleanTemplateText(stringifyFrontmatterScalar(value)))

/** Zod field parser normalizing an optional frontmatter scalar into a non-sentinel string or `null`. */
export const frontmatterOptionalSchema = z
  .unknown()
  .optional()
  .transform((value): string | null => cleanOptionalValue(stringifyFrontmatterScalar(value)))

/** Zod field parser normalizing a frontmatter boolean (`true`/`false`) or `null`. */
export const frontmatterBooleanSchema = z
  .unknown()
  .optional()
  .transform((value): boolean | null => {
    if (typeof value === 'boolean') return value
    const scalar = cleanOptionalValue(stringifyFrontmatterScalar(value))?.toLowerCase()
    if (scalar === 'true') return true
    if (scalar === 'false') return false
    return null
  })

/** Zod field parser normalizing a YAML string list or semicolon-delimited string into clean entries. */
export const frontmatterStringListSchema = z
  .unknown()
  .optional()
  .transform((value): string[] => {
    if (Array.isArray(value)) {
      return value
        .map((entry) => cleanOptionalValue(stringifyFrontmatterScalar(entry)))
        .filter((entry): entry is string => entry !== null)
    }
    const raw = cleanOptionalValue(stringifyFrontmatterScalar(value))
    if (!raw) return []
    return raw
      .split(/\s*;\s*/)
      .map((entry) => cleanOptionalValue(entry))
      .filter((entry): entry is string => entry !== null)
  })

/** Build a Zod field parser accepting a case-insensitive allowlist of string values, else `null`. */
export function createFrontmatterEnumSchema<TValue extends string>(
  allowed: readonly TValue[],
): z.ZodType<TValue | null> {
  const allowSet = new Set<string>(allowed)
  return z
    .unknown()
    .optional()
    .transform((value): TValue | null => {
      const cleaned = cleanOptionalValue(stringifyFrontmatterScalar(value))?.toLowerCase()
      return cleaned && allowSet.has(cleaned) ? (cleaned as TValue) : null
    })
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

/** Serialize a YAML frontmatter mapping and Markdown body into a canonical frontmatter document. */
export function serializeYamlFrontmatter(
  frontmatter: Record<string, unknown>,
  body: string,
): string {
  const cleanedEntries: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(frontmatter)) {
    if (value === undefined || value === null) continue
    if (Array.isArray(value) && value.length === 0) continue
    cleanedEntries[key] = value
  }
  const yamlBlock = stringifyYaml(cleanedEntries, { lineWidth: 0 }).trimEnd()
  const trimmedBody = body.replace(/^\r?\n+/, '')
  if (!trimmedBody) {
    return `---\n${yamlBlock}\n---\n`
  }
  return `---\n${yamlBlock}\n---\n\n${trimmedBody}`
}

/**
 * Extract the document title and optional status from an already-split Markdown body and raw frontmatter.
 * Prefers YAML frontmatter `title` and `status`, falling back to H1 headings and legacy `- **Status:**` bullets.
 */
export function parseBodyMarkdownMeta(
  body: string,
  rawFrontmatter: Record<string, unknown> | null,
  fallbackTitle: string,
): ArtifactMarkdownMeta {
  const titleMatch = /^#\s+(.+)$/m.exec(body)
  const bodyTitle = cleanTemplateText(titleMatch?.[1])
  const frontmatterTitle = cleanTemplateText(stringifyFrontmatterScalar(rawFrontmatter?.title))

  const frontmatterStatus = cleanTemplateText(stringifyFrontmatterScalar(rawFrontmatter?.status))
  const statusMatch = /^-\s+\*\*Status:\*\*\s*(.+)$/im.exec(body)
  const bodyStatus = cleanTemplateText(statusMatch?.[1])

  return {
    title: frontmatterTitle ?? bodyTitle ?? fallbackTitle,
    status: frontmatterStatus ?? bodyStatus ?? null,
  }
}

/**
 * Extract the document title and optional status from a Markdown artifact.
 * Prefers YAML frontmatter `status` and falls back to legacy `- **Status:**` body bullets.
 */
export function parseArtifactMarkdownMeta(
  content: string,
  fallbackTitle: string,
): ArtifactMarkdownMeta {
  const { rawFrontmatter, body } = splitLeadingFrontmatter(content)
  return parseBodyMarkdownMeta(body, rawFrontmatter, fallbackTitle)
}

/** Extract the raw value of a bullet metadata line (`- **<Label>:** <value>`) from an already-split body. */
export function extractBodyMetadataField(body: string, label: string): string | null {
  const escaped = escapeRegExp(label)
  const pattern = new RegExp(`^-\\s+\\*\\*${escaped}:\\*\\*\\s*(.+)$`, 'im')
  const match = pattern.exec(body)
  return match?.[1]?.trim() ?? null
}

/** Extract the raw value of a bullet metadata line (`- **<Label>:** <value>`), ignoring frontmatter. */
export function extractMetadataField(content: string, label: string): string | null {
  const { body } = splitLeadingFrontmatter(content)
  return extractBodyMetadataField(body, label)
}

/** Extract the body of a level-2 Markdown section (`## <heading>`) from an already-split body. */
export function extractBodyMarkdownSection(body: string, heading: string): string | null {
  const escaped = escapeRegExp(heading)
  const pattern = new RegExp(
    `^##\\s+${escaped}\\s*\\r?\\n([\\s\\S]*?)(?=^##\\s+|$(?![\\s\\S]))`,
    'im',
  )
  const match = pattern.exec(body)
  return match ? (match[1] ?? '').trim() : null
}

/** Extract the body of a level-2 Markdown section (`## <heading>`) up to the next `##` heading or EOF. */
export function extractMarkdownSection(content: string, heading: string): string | null {
  const { body } = splitLeadingFrontmatter(content)
  return extractBodyMarkdownSection(body, heading)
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
function stringifyFrontmatterScalar(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString()
  return null
}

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
