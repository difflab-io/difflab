import type { z } from 'zod'
import { defineArtifact, type ArtifactParseContext } from '../artifact.js'
import {
  baseArtifactFrontmatterSchema,
  extractBodyEnumField,
  extractBodyUrlOrValueField,
  extractIssueRef,
  parseCommonArtifactHeader,
} from '../common.js'
import {
  cleanOptionalValue,
  createFrontmatterEnumSchema,
  extractBodyMarkdownSection,
  extractBodyMetadataField,
  extractBulletItems,
  extractFirstUrl,
  frontmatterOptionalSchema,
  parseLeadingFrontmatter,
} from '../markdown.js'

// Constants -------------------------------------------------------------------
const RECOMMENDED_SCOPES: readonly RootCauseRecommendedScope[] = [
  'minimal-fix',
  'escalate-to-autospec',
]

/** Zod schema validating leading YAML frontmatter for `ROOTCAUSE.md` artifacts. */
export const rootCauseFrontmatterSchema = baseArtifactFrontmatterSchema
  .pick({ title: true, status: true, date: true, issue: true })
  .extend({
    blame_artifact: frontmatterOptionalSchema,
    originating_commit: frontmatterOptionalSchema,
    originating_pr: frontmatterOptionalSchema,
    originating_ticket: frontmatterOptionalSchema,
    originating_flow_or_plan: frontmatterOptionalSchema,
    recommended_scope: createFrontmatterEnumSchema<RootCauseRecommendedScope>(RECOMMENDED_SCOPES),
  })

// Types -----------------------------------------------------------------------
/** Recommended remediation scope declared in `ROOTCAUSE.md`. */
export type RootCauseRecommendedScope = 'minimal-fix' | 'escalate-to-autospec'

/** Validated YAML frontmatter shape for `ROOTCAUSE.md` artifacts. */
export type RootCauseFrontmatter = z.infer<typeof rootCauseFrontmatterSchema>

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
export function parseRootCauseArtifact(
  input: RootCauseArtifactInput,
  context?: ArtifactParseContext<typeof rootCauseFrontmatterSchema>,
): ParsedRootCauseArtifact {
  const { split, frontmatter: fm } =
    context ?? parseLeadingFrontmatter(input.rootCauseMd, rootCauseFrontmatterSchema)
  const { body } = split
  const header = parseCommonArtifactHeader(body, {
    slug: input.slug,
    titlePrefix: 'Root cause',
    frontmatter: fm,
    alreadySplit: true,
  })

  const blameArtifactPath =
    fm?.blame_artifact ?? cleanOptionalValue(extractBodyMetadataField(body, 'Blame artifact'))
  const originatingCommit =
    fm?.originating_commit ??
    cleanOptionalValue(extractBodyMetadataField(body, 'Originating commit'))
  const originatingPr = fm?.originating_pr
    ? (extractFirstUrl(fm.originating_pr) ?? fm.originating_pr)
    : extractBodyUrlOrValueField(body, 'Originating PR')

  const ticketRaw =
    fm?.originating_ticket ??
    cleanOptionalValue(extractBodyMetadataField(body, 'Originating ticket'))
  const originatingTicket = ticketRaw ? (extractIssueRef(ticketRaw) ?? ticketRaw) : null

  const originatingFlowOrPlan =
    fm?.originating_flow_or_plan ??
    cleanOptionalValue(extractBodyMetadataField(body, 'Originating flow / plan'))
  const recommendedScope =
    fm?.recommended_scope ?? extractBodyEnumField(body, 'Recommended scope', RECOMMENDED_SCOPES)

  const verificationSection = extractBodyMarkdownSection(body, 'Verification criteria')
  const verificationCriteria = extractBulletItems(verificationSection)

  return {
    title: header.title,
    status: header.status,
    date: header.date,
    issueRef: header.issueRef,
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
 * Parses once into a queryable document exposing `data`, validated `frontmatter`, and remediation scope helpers.
 */
export const RootCauseArtifact = defineArtifact({
  name: 'root-cause',
  frontmatterSchema: rootCauseFrontmatterSchema,
  getMarkdown: (input: RootCauseArtifactInput) => input.rootCauseMd,
  parse: parseRootCauseArtifact,
  methods: {
    /** Return true when the analysis recommends escalating from a minimal fix to `autospec`. */
    shouldEscalate: (parsed: ParsedRootCauseArtifact): boolean =>
      parsed.recommendedScope === 'escalate-to-autospec',
    /** Return true when the root cause links a companion `BLAME.md` artifact. */
    hasBlameLink: (parsed: ParsedRootCauseArtifact): boolean => parsed.blameArtifactPath !== null,
  },
})
