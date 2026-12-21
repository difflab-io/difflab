import type { z } from 'zod'
import { defineArtifact, type ArtifactParseContext } from '../artifact.js'
import {
  baseArtifactFrontmatterSchema,
  extractBodyEnumField,
  extractBodyUrlOrValueField,
  parseCommonArtifactHeader,
} from '../common.js'
import {
  cleanOptionalValue,
  createFrontmatterEnumSchema,
  extractBodyMetadataField,
  extractFirstUrl,
  frontmatterOptionalSchema,
  parseLeadingFrontmatter,
} from '../markdown.js'

// Constants -------------------------------------------------------------------
const BLAME_CONFIDENCES: readonly BlameConfidence[] = ['high', 'medium', 'low']

/** Zod schema validating leading YAML frontmatter for `BLAME.md` artifacts. */
export const blameFrontmatterSchema = baseArtifactFrontmatterSchema
  .pick({ title: true, status: true, date: true, issue: true })
  .extend({
    confidence: createFrontmatterEnumSchema<BlameConfidence>(BLAME_CONFIDENCES),
    blamed_commit: frontmatterOptionalSchema,
    originating_pr: frontmatterOptionalSchema,
    originating_flow_run: frontmatterOptionalSchema,
    originating_author: frontmatterOptionalSchema,
  })

// Types -----------------------------------------------------------------------
/** Confidence rating recorded in a `BLAME.md` attribution report. */
export type BlameConfidence = 'high' | 'medium' | 'low'

/** Validated YAML frontmatter shape for `BLAME.md` artifacts. */
export type BlameFrontmatter = z.infer<typeof blameFrontmatterSchema>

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
}

// API -------------------------------------------------------------------------
/** Parse a `BLAME.md` report into structured regression attribution fields. */
export function parseBlameArtifact(
  input: BlameArtifactInput,
  context?: ArtifactParseContext<typeof blameFrontmatterSchema>,
): ParsedBlameArtifact {
  const { split, frontmatter: fm } =
    context ?? parseLeadingFrontmatter(input.blameMd, blameFrontmatterSchema)
  const { body } = split
  const header = parseCommonArtifactHeader(body, {
    slug: input.slug,
    titlePrefix: 'Blame',
    frontmatter: fm,
    alreadySplit: true,
  })

  const confidence = fm?.confidence ?? extractBodyEnumField(body, 'Confidence', BLAME_CONFIDENCES)
  const blamedCommit =
    fm?.blamed_commit ?? cleanOptionalValue(extractBodyMetadataField(body, 'Blamed commit'))
  const originatingPr = fm?.originating_pr
    ? (extractFirstUrl(fm.originating_pr) ?? fm.originating_pr)
    : extractBodyUrlOrValueField(body, 'Originating PR')
  const originatingFlowRunId =
    fm?.originating_flow_run ??
    cleanOptionalValue(extractBodyMetadataField(body, 'Originating flow run'))
  const originatingAuthor =
    fm?.originating_author ??
    cleanOptionalValue(extractBodyMetadataField(body, 'Originating author'))

  return {
    title: header.title,
    status: header.status,
    date: header.date,
    issueRef: header.issueRef,
    confidence,
    blamedCommit,
    originatingPr,
    originatingFlowRunId,
    originatingAuthor,
  }
}

/**
 * First-class `BLAME.md` artifact contract built with `defineArtifact`.
 * Parses once into a queryable document exposing `data`, validated `frontmatter`, and attribution query helpers.
 */
export const BlameArtifact = defineArtifact({
  name: 'blame',
  frontmatterSchema: blameFrontmatterSchema,
  getMarkdown: (input: BlameArtifactInput) => input.blameMd,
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
