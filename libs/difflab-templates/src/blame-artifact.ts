import { defineArtifact } from './artifact.js'
import { extractIssueRef } from './flow-artifact.js'
import {
  cleanOptionalValue,
  cleanTemplateText,
  extractFirstUrl,
  extractMarkdownSection,
  extractMetadataField,
} from './markdown.js'

// Constants -------------------------------------------------------------------
const BLAME_TITLE_PATTERN = /^#\s+Blame:\s*(.+)$/m
const AFFECTED_FILE_PATTERN = /^-\s+`([^`]+)`/

// Types -----------------------------------------------------------------------
/** Confidence rating recorded in a `BLAME.md` attribution report. */
export type BlameConfidence = 'high' | 'medium' | 'low'

/** Raw contents of a Difflab `BLAME.md` artifact. */
export type BlameArtifactInput = {
  slug?: string
  blameMd: string
}

/** Structured fields extracted purely from a `BLAME.md` report. */
export type ParsedBlameArtifact = {
  title: string
  status: string | null
  date: string | null
  issueRef: string | null
  confidence: BlameConfidence | null
  blamedCommit: string | null
  originatingPr: string | null
  originatingFlowRunId: string | null
  originatingAuthor: string | null
  affectedFiles: string[]
}

// API -------------------------------------------------------------------------
/** Parse a `BLAME.md` report into structured regression attribution fields and affected file paths. */
export function parseBlameArtifact(input: BlameArtifactInput): ParsedBlameArtifact {
  const titleMatch = BLAME_TITLE_PATTERN.exec(input.blameMd)
  const title = cleanTemplateText(titleMatch?.[1]) ?? input.slug ?? ''

  const status = cleanTemplateText(extractMetadataField(input.blameMd, 'Status'))
  const date = cleanOptionalValue(extractMetadataField(input.blameMd, 'Date'))

  const issueField = cleanOptionalValue(extractMetadataField(input.blameMd, 'Issue'))
  const issueRef = issueField
    ? (extractIssueRef(issueField, null, input.slug ?? null) ?? issueField)
    : null

  const rawConfidence = cleanOptionalValue(
    extractMetadataField(input.blameMd, 'Confidence'),
  )?.toLowerCase()
  const confidence: BlameConfidence | null =
    rawConfidence === 'high' || rawConfidence === 'medium' || rawConfidence === 'low'
      ? rawConfidence
      : null

  const blamedCommit = cleanOptionalValue(extractMetadataField(input.blameMd, 'Blamed commit'))
  const prRaw = cleanOptionalValue(extractMetadataField(input.blameMd, 'Originating PR'))
  const originatingPr = extractFirstUrl(prRaw) ?? prRaw
  const originatingFlowRunId = cleanOptionalValue(
    extractMetadataField(input.blameMd, 'Originating flow run'),
  )
  const originatingAuthor = cleanOptionalValue(
    extractMetadataField(input.blameMd, 'Originating author'),
  )

  const affectedSection = extractMarkdownSection(input.blameMd, 'Affected files and symbols')
  const affectedFiles = extractAffectedFiles(affectedSection)

  return {
    title,
    status,
    date,
    issueRef,
    confidence,
    blamedCommit,
    originatingPr,
    originatingFlowRunId,
    originatingAuthor,
    affectedFiles,
  }
}

/**
 * First-class `BLAME.md` artifact contract built with `defineArtifact`.
 * Parses once into a queryable document exposing `data` plus attribution query helpers.
 */
export const BlameArtifact = defineArtifact({
  name: 'blame',
  parse: parseBlameArtifact,
  methods: {
    /** Return true when the blame report resolved a commit, PR, or originating flow run. */
    hasAttribution: (parsed: ParsedBlameArtifact): boolean =>
      parsed.blamedCommit !== null ||
      parsed.originatingPr !== null ||
      parsed.originatingFlowRunId !== null,
    /** Return true when attribution confidence is explicitly `high`. */
    isHighConfidence: (parsed: ParsedBlameArtifact): boolean => parsed.confidence === 'high',
  },
})

// Helpers ---------------------------------------------------------------------
function extractAffectedFiles(section: string | null): string[] {
  if (!section) return []
  const files: string[] = []
  for (const rawLine of section.split(/\r?\n/)) {
    const match = AFFECTED_FILE_PATTERN.exec(rawLine.trim())
    if (!match?.[1]) continue
    const cleaned = cleanOptionalValue(match[1])
    if (cleaned) files.push(cleaned)
  }
  return files
}
