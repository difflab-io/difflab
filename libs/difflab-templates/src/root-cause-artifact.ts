import { defineArtifact } from './artifact.js'
import {
  extractEnumField,
  extractIssueRef,
  extractUrlOrValueField,
  parseCommonArtifactHeader,
} from './common.js'
import {
  cleanOptionalValue,
  extractBulletItems,
  extractMarkdownSection,
  extractMetadataField,
} from './markdown.js'

// Constants -------------------------------------------------------------------
const RECOMMENDED_SCOPES = ['minimal-fix', 'escalate-to-autospec'] as const

// Types -----------------------------------------------------------------------
/** Recommended remediation scope declared in `ROOTCAUSE.md`. */
export type RootCauseRecommendedScope = (typeof RECOMMENDED_SCOPES)[number]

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
  const header = parseCommonArtifactHeader(input.rootCauseMd, {
    slug: input.slug,
    titlePrefix: 'Root cause',
  })
  const ticketRaw = cleanOptionalValue(
    extractMetadataField(input.rootCauseMd, 'Originating ticket'),
  )
  const verificationSection = extractMarkdownSection(input.rootCauseMd, 'Verification criteria')

  return {
    title: header.title,
    status: header.status,
    date: header.date,
    issueRef: header.issueRef,
    blameArtifactPath: cleanOptionalValue(
      extractMetadataField(input.rootCauseMd, 'Blame artifact'),
    ),
    originatingCommit: cleanOptionalValue(
      extractMetadataField(input.rootCauseMd, 'Originating commit'),
    ),
    originatingPr: extractUrlOrValueField(input.rootCauseMd, 'Originating PR'),
    originatingTicket: ticketRaw ? (extractIssueRef(ticketRaw) ?? ticketRaw) : null,
    originatingFlowOrPlan: cleanOptionalValue(
      extractMetadataField(input.rootCauseMd, 'Originating flow / plan'),
    ),
    recommendedScope: extractEnumField(input.rootCauseMd, 'Recommended scope', RECOMMENDED_SCOPES),
    verificationCriteria: extractBulletItems(verificationSection),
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
