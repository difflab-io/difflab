import { z } from 'zod'
import {
  cleanOptionalValue,
  cleanTemplateText,
  extractBodyMetadataField,
  extractFirstUrl,
  extractMetadataField,
  frontmatterBooleanSchema,
  frontmatterOptionalSchema,
  frontmatterStringListSchema,
  frontmatterTextSchema,
  splitLeadingFrontmatter,
} from './markdown.js'

// Constants -------------------------------------------------------------------
const SLUG_DATE_PATTERN = /^(\d{2})(\d{2})(\d{2})-/
const ISSUE_REF_PATTERN = /\b([A-Z]{2,10}-\d+)\b/g
const LOWERCASE_TEAM_ISSUE_PATTERN = /(?:^|[^a-z0-9])((?:diff|clo|hype|read|oh)-\d+)\b/i
const IGNORED_ISSUE_PREFIXES = new Set([
  'SHA',
  'UTF',
  'ISO',
  'RFC',
  'HTTP',
  'TLS',
  'SSL',
  'AES',
  'RSA',
  'OIDC',
  'HTML',
  'CSS',
  'JSON',
  'YAML',
  'UUID',
  'POSIX',
  'ASCII',
])

/** Shared base Zod frontmatter schema for common Difflab artifact metadata fields. */
export const baseArtifactFrontmatterSchema = z.object({
  title: frontmatterTextSchema,
  status: frontmatterTextSchema,
  date: frontmatterOptionalSchema,
  branch: frontmatterOptionalSchema,
  issue: frontmatterOptionalSchema,
  pr: frontmatterOptionalSchema,
})

/** Shared Zod frontmatter schema for imported legacy artifact provenance metadata. */
export const importProvenanceFrontmatterSchema = z.object({
  imported: frontmatterBooleanSchema,
  imported_from: frontmatterOptionalSchema,
  legacy_source: frontmatterOptionalSchema,
  compatibility_notes: frontmatterStringListSchema,
})

// Types -----------------------------------------------------------------------
/** Validated common YAML frontmatter fields shared across Difflab artifacts. */
export type BaseArtifactFrontmatter = z.infer<typeof baseArtifactFrontmatterSchema>

/** Validated YAML frontmatter provenance fields shared by imported flows and artifacts. */
export type ImportProvenanceFrontmatter = z.infer<typeof importProvenanceFrontmatterSchema>

/** Common header metadata shared across Difflab Markdown artifacts (`title`, `status`, `date`, `branchName`, `issueRef`). */
export type CommonArtifactHeader = {
  title: string
  status: string | null
  date: string | null
  branchName: string | null
  issueRef: string | null
}

/** Options controlling how `parseCommonArtifactHeader` extracts shared artifact metadata. */
export type CommonArtifactHeaderOptions = {
  slug?: string
  titlePrefix?: string
  fallbackTitle?: string
  fallbackIssueFromBody?: boolean
  frontmatter?: Partial<BaseArtifactFrontmatter> | null
  alreadySplit?: boolean
}

// API -------------------------------------------------------------------------
/**
 * Parse the common header fields shared across Difflab Markdown artifacts (`title`, `status`,
 * `date`, `branchName`, and `issueRef`), preferring validated YAML frontmatter and falling back
 * to legacy Markdown-body bullets and headings while cleaning unfilled template placeholders.
 */
export function parseCommonArtifactHeader(
  content: string,
  options: CommonArtifactHeaderOptions = {},
): CommonArtifactHeader {
  const split = options.alreadySplit ? null : splitLeadingFrontmatter(content)
  const body = split ? split.body : content
  const fm =
    options.frontmatter !== undefined
      ? options.frontmatter
      : split?.rawFrontmatter
        ? (() => {
            const parsed = baseArtifactFrontmatterSchema.safeParse(split.rawFrontmatter)
            return parsed.success ? parsed.data : null
          })()
        : null

  const titlePattern = options.titlePrefix
    ? new RegExp(`^#\\s+${escapeRegExp(options.titlePrefix)}:\\s*(.+)$`, 'm')
    : /^#\s+(.+)$/m
  const titleMatch = titlePattern.exec(body)
  const title =
    fm?.title ?? cleanTemplateText(titleMatch?.[1]) ?? options.fallbackTitle ?? options.slug ?? ''

  const status = fm?.status ?? cleanTemplateText(extractBodyMetadataField(body, 'Status'))
  const date = fm?.date ?? cleanOptionalValue(extractBodyMetadataField(body, 'Date'))

  const rawBranch = fm?.branch ?? cleanOptionalValue(extractBodyMetadataField(body, 'Branch'))
  const branchName = rawBranch && rawBranch.toLowerCase() !== 'auto' ? rawBranch : null

  const issueField = fm?.issue ?? cleanOptionalValue(extractBodyMetadataField(body, 'Issue'))
  const issueRef =
    (issueField
      ? (extractIssueRef(issueField, branchName, options.slug ?? null) ?? issueField)
      : null) ??
    (options.fallbackIssueFromBody ? extractIssueRef(body, branchName, options.slug ?? null) : null)

  return { title, status, date, branchName, issueRef }
}

/** Extract an optional metadata field matched case-insensitively against an allowed enum list. */
export function extractEnumField<T extends string>(
  content: string,
  label: string,
  allowed: readonly T[],
): T | null {
  return matchAllowedEnum(cleanOptionalValue(extractMetadataField(content, label)), allowed)
}

/** Extract an optional metadata field from an already-split body matched against an allowed enum list. */
export function extractBodyEnumField<T extends string>(
  body: string,
  label: string,
  allowed: readonly T[],
): T | null {
  return matchAllowedEnum(cleanOptionalValue(extractBodyMetadataField(body, label)), allowed)
}

/** Extract the first URL from an optional metadata field, falling back to its cleaned scalar value. */
export function extractUrlOrValueField(content: string, label: string): string | null {
  const raw = cleanOptionalValue(extractMetadataField(content, label))
  if (!raw) return null
  return extractFirstUrl(raw) ?? raw
}

/** Extract the first URL from an already-split body metadata field, falling back to its cleaned value. */
export function extractBodyUrlOrValueField(body: string, label: string): string | null {
  const raw = cleanOptionalValue(extractBodyMetadataField(body, label))
  if (!raw) return null
  return extractFirstUrl(raw) ?? raw
}

/** Extract the first non-technical issue identifier (`TEAM-123`) from text, branch name, or slug. */
export function extractIssueRef(
  text: string,
  branchName: string | null = null,
  slug: string | null = null,
): string | null {
  for (const match of text.matchAll(ISSUE_REF_PATTERN)) {
    const token = match[1]
    if (!token) continue
    const prefix = token.split('-')[0] ?? ''
    if (IGNORED_ISSUE_PREFIXES.has(prefix)) continue
    return token
  }
  for (const candidate of [branchName, slug, text]) {
    if (!candidate) continue
    const m = LOWERCASE_TEAM_ISSUE_PATTERN.exec(candidate)
    if (m?.[1]) return m[1].toUpperCase()
  }
  return null
}

/** Parse a leading `YYMMDD-` slug prefix into a noon-UTC ISO timestamp, or `null` if absent. */
export function parseSlugDateIso(slug: string): string | null {
  const match = SLUG_DATE_PATTERN.exec(slug)
  if (!match) return null
  const [, yy, mm, dd] = match
  const iso = `20${yy}-${mm}-${dd}T12:00:00.000Z`
  return Number.isNaN(Date.parse(iso)) ? null : iso
}

// Helpers ---------------------------------------------------------------------
function matchAllowedEnum<T extends string>(raw: string | null, allowed: readonly T[]): T | null {
  const lowered = raw?.toLowerCase()
  if (!lowered) return null
  return allowed.find((candidate) => candidate.toLowerCase() === lowered) ?? null
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
