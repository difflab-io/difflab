import { defineArtifact } from './artifact.js'
import { extractIssueRef } from './flow-artifact.js'
import {
  cleanOptionalValue,
  cleanTemplateText,
  extractBulletItems,
  extractFirstUrl,
  extractMarkdownSection,
  extractMetadataField,
} from './markdown.js'

// Constants -------------------------------------------------------------------
const ROOT_CAUSE_TITLE_PATTERN = /^#\s+Root cause:\s*(.+)$/m

// Types -----------------------------------------------------------------------
/** Recommended remediation scope declared in `ROOTCAUSE.md`. */
export type RootCauseRecommendedScope = 'minimal-fix' | 'escalate-to-autospec'

/** Raw contents of a Difflab `ROOTCAUSE.md` artifact. */
export type RootCauseArtifactInput = {
  slug?: string
  rootCauseMd: string
}

/** Structured fields extracted purely from a `ROOTCAUSE.md` document. */
export type ParsedRootCauseArtifact = {
  title: string
  status: string | null
  date: string | null
  issueRef: string | null
  blameArtifactPath: string | null
  originatingCommit: string | null
  originatingPr: string | null
  originatingTicket: string | null
  originatingFlowOrPlan: string | null
  recommendedScope: RootCauseRecommendedScope | null
  verificationCriteria: string[]
}

// API -------------------------------------------------------------------------
/** Parse a `ROOTCAUSE.md` document into structured provenance, escalation scope, and verification criteria. */
export function parseRootCauseArtifact(input: RootCauseArtifactInput): ParsedRootCauseArtifact {
  const titleMatch = ROOT_CAUSE_TITLE_PATTERN.exec(input.rootCauseMd)
  const title = cleanTemplateText(titleMatch?.[1]) ?? input.slug ?? ''

  const status = cleanTemplateText(extractMetadataField(input.rootCauseMd, 'Status'))
  const date = cleanOptionalValue(extractMetadataField(input.rootCauseMd, 'Date'))

  const issueField = cleanOptionalValue(extractMetadataField(input.rootCauseMd, 'Issue'))
  const issueRef = issueField
    ? (extractIssueRef(issueField, null, input.slug ?? null) ?? issueField)
    : null

  const blameArtifactPath = cleanOptionalValue(
    extractMetadataField(input.rootCauseMd, 'Blame artifact'),
  )
  const originatingCommit = cleanOptionalValue(
    extractMetadataField(input.rootCauseMd, 'Originating commit'),
  )
  const prRaw = cleanOptionalValue(extractMetadataField(input.rootCauseMd, 'Originating PR'))
  const originatingPr = extractFirstUrl(prRaw) ?? prRaw

  const ticketRaw = cleanOptionalValue(
    extractMetadataField(input.rootCauseMd, 'Originating ticket'),
  )
  const originatingTicket = ticketRaw ? (extractIssueRef(ticketRaw) ?? ticketRaw) : null

  const originatingFlowOrPlan = cleanOptionalValue(
    extractMetadataField(input.rootCauseMd, 'Originating flow / plan'),
  )

  const rawScope = cleanOptionalValue(
    extractMetadataField(input.rootCauseMd, 'Recommended scope'),
  )?.toLowerCase()
  const recommendedScope: RootCauseRecommendedScope | null =
    rawScope === 'minimal-fix' || rawScope === 'escalate-to-autospec' ? rawScope : null

  const verificationSection = extractMarkdownSection(input.rootCauseMd, 'Verification criteria')
  const verificationCriteria = extractBulletItems(verificationSection)

  return {
    title,
    status,
    date,
    issueRef,
    blameArtifactPath,
    originatingCommit,
    originatingPr,
    originatingTicket,
    originatingFlowOrPlan,
    recommendedScope,
    verificationCriteria,
  }
}

/**
 * First-class `ROOTCAUSE.md` artifact contract built with `defineArtifact`.
 * Parses once into a queryable document exposing `data` plus remediation scope helpers.
 */
export const RootCauseArtifact = defineArtifact({
  name: 'root-cause',
  parse: parseRootCauseArtifact,
  methods: {
    /** Return true when the analysis recommends escalating from a minimal fix to `autospec`. */
    shouldEscalate: (parsed: ParsedRootCauseArtifact): boolean =>
      parsed.recommendedScope === 'escalate-to-autospec',
    /** Return true when the root cause links a companion `BLAME.md` artifact. */
    hasBlameLink: (parsed: ParsedRootCauseArtifact): boolean => parsed.blameArtifactPath !== null,
  },
})
