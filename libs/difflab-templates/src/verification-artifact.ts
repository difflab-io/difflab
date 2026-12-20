import type { z } from 'zod'
import { defineArtifact, type ArtifactParseContext } from './artifact.js'
import { baseArtifactFrontmatterSchema, parseCommonArtifactHeader } from './common.js'
import {
  cleanOptionalValue,
  cleanTemplateText,
  createFrontmatterEnumSchema,
  extractBodyMarkdownSection,
  extractBulletItems,
  frontmatterOptionalSchema,
  parseLeadingFrontmatter,
} from './markdown.js'

// Constants -------------------------------------------------------------------
const VERIFICATION_VERDICTS: readonly VerificationVerdict[] = ['pass', 'fail', 'blocked']
const SOURCE_PREFIX_PATTERN = /^(bdd|supplemental)(?:\s*(?:\((.+)\)|[—:-]\s*(.+)))?$/i
const EVIDENCE_HEADING_PATTERN = /^###\s+(.+)$/gm
const ARTIFACT_LINE_PATTERN = /^-\s+\*\*Artifact:\*\*\s*(.+)$/im
const SOURCE_LINE_PATTERN = /^-\s+\*\*Source:\*\*\s*(.+)$/im
const METHODOLOGY_LINE_PATTERN = /^-\s+\*\*Methodology:\*\*\s*(.+)$/im
const OBSERVED_HEADER_PATTERN = /^-\s+\*\*Observed:\*\*[ \t]*(.*)$/im
const MARKDOWN_LINK_PATTERN = /^!?\[[^\]]*\]\(([^)]+)\)/
const NONE_SENTINEL_PATTERN = /^none\.?$/i

/** Zod schema validating leading YAML frontmatter for verification report artifacts. */
export const verificationFrontmatterSchema = baseArtifactFrontmatterSchema
  .pick({ title: true })
  .extend({
    verdict: createFrontmatterEnumSchema<VerificationVerdict>(VERIFICATION_VERDICTS),
    target: frontmatterOptionalSchema,
    revision: frontmatterOptionalSchema,
    verifier: frontmatterOptionalSchema,
  })

// Types -----------------------------------------------------------------------
/** Supported verdicts declared by the canonical `verification-report.md` template. */
export type VerificationVerdict = 'pass' | 'fail' | 'blocked'

/** Supported evidence origins recorded per verified criterion. */
export type VerificationEvidenceSource = 'bdd' | 'supplemental'

/** Validated YAML frontmatter shape for verification report artifacts. */
export type VerificationFrontmatter = z.infer<typeof verificationFrontmatterSchema>

/** Raw contents of a Difflab verification report artifact. */
export type VerificationArtifactInput = {
  slug?: string
  reportMd: string
}

/** One `### <criterion>` evidence entry parsed from `## Evidence`. */
export type VerificationEvidenceEntry = {
  criterion: string
  artifactPath: string | null
  source: VerificationEvidenceSource | null
  sourceDetail: string | null
  methodology: string
  observed: string
}

/** Structured fields extracted purely from a `verification-report.md` document. */
export type ParsedVerificationArtifact = {
  title: string
  verdict: VerificationVerdict | null
  target: string | null
  revision: string | null
  verifier: string | null
  evidence: VerificationEvidenceEntry[]
  artifactsInspectedCount: number
  artifactPaths: string[]
  supplementalCount: number
  issues: string[]
}

// API -------------------------------------------------------------------------
/** Parse a verification report document into structured verdict, evidence entries, and issue lists. */
export function parseVerificationArtifact(
  input: VerificationArtifactInput,
  context?: ArtifactParseContext<typeof verificationFrontmatterSchema>,
): ParsedVerificationArtifact {
  const { split, frontmatter: fm } =
    context ?? parseLeadingFrontmatter(input.reportMd, verificationFrontmatterSchema)
  const { body } = split
  const header = parseCommonArtifactHeader(body, {
    slug: input.slug,
    titlePrefix: 'Verification',
    frontmatter: fm,
    alreadySplit: true,
  })

  const verdict = fm?.verdict ?? null
  const target = fm?.target ?? null
  const revision = fm?.revision ?? null
  const verifier = fm?.verifier ?? null

  const evidenceSection = extractBodyMarkdownSection(body, 'Evidence')
  const evidence = parseEvidenceEntries(evidenceSection)
  const inspectedEntries = evidence.filter(
    (entry): entry is VerificationEvidenceEntry & { artifactPath: string } =>
      Boolean(entry.artifactPath && entry.observed),
  )
  const artifactPaths = inspectedEntries.map((entry) => entry.artifactPath)
  const supplementalCount = evidence.filter((entry) => entry.source === 'supplemental').length

  const issuesSection = extractBodyMarkdownSection(body, 'Issues and Limits')
  const issues = extractBulletItems(issuesSection).filter(
    (item) => !NONE_SENTINEL_PATTERN.test(item.trim()),
  )

  return {
    title: header.title,
    verdict,
    target,
    revision,
    verifier,
    evidence,
    artifactsInspectedCount: inspectedEntries.length,
    artifactPaths,
    supplementalCount,
    issues,
  }
}

/**
 * First-class verification report artifact contract built with `defineArtifact`.
 * Parses once into a queryable document exposing `data`, validated `frontmatter`, and verification gate helpers.
 */
export const VerificationArtifact = defineArtifact({
  name: 'verification-report',
  frontmatterSchema: verificationFrontmatterSchema,
  getMarkdown: (input: VerificationArtifactInput) => input.reportMd,
  parse: parseVerificationArtifact,
  methods: {
    /** Return true only when `verdict` is `pass` and at least one concrete artifact was inspected. */
    isPassed: (parsed: ParsedVerificationArtifact): boolean =>
      parsed.verdict === 'pass' && parsed.artifactsInspectedCount > 0,
    /** Return true when at least one evidence entry includes both an artifact path and observed details. */
    hasInspectedArtifacts: (parsed: ParsedVerificationArtifact): boolean =>
      parsed.artifactsInspectedCount > 0,
    /** Return true when one or more non-empty issues or limits are recorded. */
    hasIssues: (parsed: ParsedVerificationArtifact): boolean => parsed.issues.length > 0,
  },
})

// Helpers ---------------------------------------------------------------------
/** Parse `###` evidence entries from a `## Evidence` section (shared with `RegressionArtifact`). */
export function parseEvidenceEntries(section: string | null): VerificationEvidenceEntry[] {
  if (!section) return []
  const headings = [...section.matchAll(EVIDENCE_HEADING_PATTERN)]
  const entries: VerificationEvidenceEntry[] = []

  for (let index = 0; index < headings.length; index += 1) {
    const heading = headings[index]
    if (!heading || heading.index === undefined) continue
    const criterion = cleanTemplateText(heading[1])
    if (!criterion) continue

    const start = heading.index + heading[0].length
    const next = headings[index + 1]
    const body = section.slice(start, next?.index ?? section.length)

    const artifactPath = parseArtifactPath(ARTIFACT_LINE_PATTERN.exec(body)?.[1])
    const { source, sourceDetail } = parseEvidenceSource(SOURCE_LINE_PATTERN.exec(body)?.[1])
    const methodology = cleanTemplateText(METHODOLOGY_LINE_PATTERN.exec(body)?.[1]) ?? ''
    const observed = parseObservedText(body)

    entries.push({
      criterion,
      artifactPath,
      source,
      sourceDetail,
      methodology,
      observed,
    })
  }

  return entries
}

function parseArtifactPath(raw: string | undefined): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  const linkMatch = MARKDOWN_LINK_PATTERN.exec(trimmed)
  const candidate = linkMatch?.[1]?.trim() ?? trimmed.replace(/^`+|`+$/g, '').trim()
  return cleanOptionalValue(candidate)
}

function parseEvidenceSource(raw: string | undefined): {
  source: VerificationEvidenceSource | null
  sourceDetail: string | null
} {
  const cleaned = cleanOptionalValue(raw)?.replace(/^`+|`+$/g, '')
  if (!cleaned) return { source: null, sourceDetail: null }
  const match = SOURCE_PREFIX_PATTERN.exec(cleaned)
  if (!match?.[1]) return { source: null, sourceDetail: null }
  const source = match[1].toLowerCase() as VerificationEvidenceSource
  const detailRaw = match[2] ?? match[3]
  const sourceDetail = detailRaw ? cleanOptionalValue(detailRaw) : null
  return { source, sourceDetail }
}

function parseObservedText(body: string): string {
  const match = OBSERVED_HEADER_PATTERN.exec(body)
  if (!match || match.index === undefined) return ''

  const inline = cleanTemplateText(match[1])
  const afterLine = body.slice(match.index + match[0].length)
  const nestedBullets: string[] = []

  for (const line of afterLine.split(/\r?\n/)) {
    if (line === '' && nestedBullets.length === 0) continue
    const bulletMatch = /^[ \t]+[-*]\s+(.+)$/.exec(line)
    if (bulletMatch?.[1]) {
      const cleaned = cleanTemplateText(bulletMatch[1])
      if (cleaned) nestedBullets.push(cleaned)
      continue
    }
    break
  }

  return [inline, ...nestedBullets].filter(Boolean).join(' ')
}
