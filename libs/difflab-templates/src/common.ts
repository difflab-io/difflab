import {
  cleanOptionalValue,
  cleanTemplateText,
  extractFirstUrl,
  extractMetadataField,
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

// Types -----------------------------------------------------------------------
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
}

// API -------------------------------------------------------------------------
/**
 * Parse the common header fields shared across Difflab Markdown artifacts (`title`, `status`,
 * `date`, `branchName`, and `issueRef`), cleaning unfilled template placeholders consistently.
 */
export function parseCommonArtifactHeader(
  content: string,
  options: CommonArtifactHeaderOptions = {},
): CommonArtifactHeader {
  const { body } = splitLeadingFrontmatter(content)
  const titlePattern = options.titlePrefix
    ? new RegExp(`^#\\s+${escapeRegExp(options.titlePrefix)}:\\s*(.+)$`, 'm')
    : /^#\s+(.+)$/m
  const titleMatch = titlePattern.exec(body)
  const title = cleanTemplateText(titleMatch?.[1]) ?? options.fallbackTitle ?? options.slug ?? ''

  const status = cleanTemplateText(extractMetadataField(body, 'Status'))
  const date = cleanOptionalValue(extractMetadataField(body, 'Date'))

  const rawBranch = cleanOptionalValue(extractMetadataField(body, 'Branch'))
  const branchName = rawBranch && rawBranch.toLowerCase() !== 'auto' ? rawBranch : null

  const issueField = cleanOptionalValue(extractMetadataField(body, 'Issue'))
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
  const raw = cleanOptionalValue(extractMetadataField(content, label))?.toLowerCase()
  if (!raw) return null
  return allowed.find((candidate) => candidate.toLowerCase() === raw) ?? null
}

/** Extract the first URL from an optional metadata field, falling back to its cleaned scalar value. */
export function extractUrlOrValueField(content: string, label: string): string | null {
  const raw = cleanOptionalValue(extractMetadataField(content, label))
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
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
