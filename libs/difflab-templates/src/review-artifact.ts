import { defineArtifact } from './artifact.js'
import {
  cleanOptionalValue,
  cleanTemplateText,
  extractMarkdownSection,
  extractMetadataField,
} from './markdown.js'

// Constants -------------------------------------------------------------------
const REVIEW_TITLE_PATTERN = /^#\s+Review:\s*(.+)$/m
const CHANGE_REQUEST_HEADING_PATTERN = /^###\s+(.+)$/gm
const STATUS_LINE_PATTERN = /^-\s+\*\*Status:\*\*\s*(.+)$/im

// Types -----------------------------------------------------------------------
/** Supported review modes declared by the canonical `code-review.md` template. */
export type ReviewMode = 'normal' | 'adversarial'

/** Raw contents of a Difflab `REVIEW.md` artifact. */
export type ReviewArtifactInput = {
  slug?: string
  reviewMd: string
}

/** Severity breakdown parsed from the `## Findings` table in `REVIEW.md`. */
export type ReviewFindingsSummary = {
  blocking: number
  consider: number
  note: number
  total: number
}

/** Structured fields extracted purely from a `REVIEW.md` document. */
export type ParsedReviewArtifact = {
  title: string
  revision: string | null
  intent: string | null
  reviewer: string | null
  mode: ReviewMode | null
  changeRequestsTotal: number
  changeRequestsOpen: number
  changeRequestsInProgress: number
  changeRequestsResolved: number
  findings: ReviewFindingsSummary
}

// API -------------------------------------------------------------------------
/** Parse a `REVIEW.md` document into structured review metadata, change request counts, and findings counts. */
export function parseReviewArtifact(input: ReviewArtifactInput): ParsedReviewArtifact {
  const titleMatch = REVIEW_TITLE_PATTERN.exec(input.reviewMd)
  const title = cleanTemplateText(titleMatch?.[1]) ?? input.slug ?? ''

  const revision = cleanOptionalValue(extractMetadataField(input.reviewMd, 'Revision'))
  const intent = cleanOptionalValue(extractMetadataField(input.reviewMd, 'Intent'))
  const reviewer = cleanOptionalValue(extractMetadataField(input.reviewMd, 'Reviewer'))
  const rawMode = cleanOptionalValue(extractMetadataField(input.reviewMd, 'Mode'))?.toLowerCase()
  const mode: ReviewMode | null = rawMode === 'normal' || rawMode === 'adversarial' ? rawMode : null

  const changeRequestsSection = extractMarkdownSection(input.reviewMd, 'Change Requests')
  const requestCounts = countChangeRequests(changeRequestsSection)

  const findingsSection = extractMarkdownSection(input.reviewMd, 'Findings')
  const findings = countFindings(findingsSection)

  return {
    title,
    revision,
    intent,
    reviewer,
    mode,
    ...requestCounts,
    findings,
  }
}

/**
 * First-class `REVIEW.md` artifact contract built with `defineArtifact`.
 * Parses once into a queryable document exposing `data` plus review gate helpers.
 */
export const ReviewArtifact = defineArtifact({
  name: 'review',
  parse: parseReviewArtifact,
  methods: {
    /** Return true when one or more blocking findings exist in the review report. */
    hasBlockingFindings: (parsed: ParsedReviewArtifact): boolean => parsed.findings.blocking > 0,
    /** Return true when any change request remains open or in progress. */
    hasOpenRequests: (parsed: ParsedReviewArtifact): boolean =>
      parsed.changeRequestsOpen > 0 || parsed.changeRequestsInProgress > 0,
    /** Return true when the review contains zero findings and zero open change requests. */
    isClean: (parsed: ParsedReviewArtifact): boolean =>
      parsed.findings.total === 0 &&
      parsed.changeRequestsOpen === 0 &&
      parsed.changeRequestsInProgress === 0,
  },
})

// Helpers ---------------------------------------------------------------------
function countChangeRequests(section: string | null): {
  changeRequestsTotal: number
  changeRequestsOpen: number
  changeRequestsInProgress: number
  changeRequestsResolved: number
} {
  if (!section) {
    return {
      changeRequestsTotal: 0,
      changeRequestsOpen: 0,
      changeRequestsInProgress: 0,
      changeRequestsResolved: 0,
    }
  }

  const headings = [...section.matchAll(CHANGE_REQUEST_HEADING_PATTERN)]
  let total = 0
  let open = 0
  let inProgress = 0
  let resolved = 0

  for (let index = 0; index < headings.length; index += 1) {
    const heading = headings[index]
    if (!heading || heading.index === undefined) continue
    const label = cleanTemplateText(heading[1])
    if (!label) continue

    const start = heading.index + heading[0].length
    const next = headings[index + 1]
    const end = next?.index ?? section.length
    const body = section.slice(start, end)

    const rawStatus = cleanTemplateText(STATUS_LINE_PATTERN.exec(body)?.[1])?.toLowerCase() ?? null
    total += 1
    if (rawStatus === 'resolved') {
      resolved += 1
    } else if (rawStatus === 'in progress' || rawStatus === 'in-progress') {
      inProgress += 1
    } else if (rawStatus === 'open') {
      open += 1
    }
  }

  return {
    changeRequestsTotal: total,
    changeRequestsOpen: open,
    changeRequestsInProgress: inProgress,
    changeRequestsResolved: resolved,
  }
}

function countFindings(section: string | null): ReviewFindingsSummary {
  const counts: ReviewFindingsSummary = { blocking: 0, consider: 0, note: 0, total: 0 }
  if (!section) return counts

  for (const rawLine of section.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line.startsWith('|')) continue
    const cells = line
      .split('|')
      .map((cell) => cell.trim())
      .filter((_, idx, arr) => idx > 0 && idx < arr.length - 1)
    if (cells.length === 0) continue
    const first = (cells[0] ?? '')
      .replace(/^[*_`]+|[*_`]+$/g, '')
      .trim()
      .toLowerCase()
    if (first === 'severity' || /^:?-+:?$/.test(first)) continue
    const cleaned = cleanTemplateText(first)?.toLowerCase()
    if (cleaned === 'blocking') {
      counts.blocking += 1
      counts.total += 1
    } else if (cleaned === 'consider') {
      counts.consider += 1
      counts.total += 1
    } else if (cleaned === 'note') {
      counts.note += 1
      counts.total += 1
    }
  }

  return counts
}
