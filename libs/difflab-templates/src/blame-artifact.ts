import { defineArtifact } from './artifact.js'
import { extractEnumField, extractUrlOrValueField, parseCommonArtifactHeader } from './common.js'
import { cleanOptionalValue, extractMarkdownSection, extractMetadataField } from './markdown.js'

// Constants -------------------------------------------------------------------
const BLAME_CONFIDENCES = ['high', 'medium', 'low'] as const
const AFFECTED_FILE_PATTERN = /^-\s+`([^`]+)`/

// Types -----------------------------------------------------------------------
/** Confidence rating recorded in a `BLAME.md` attribution report. */
export type BlameConfidence = (typeof BLAME_CONFIDENCES)[number]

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
  const header = parseCommonArtifactHeader(input.blameMd, {
    slug: input.slug,
    titlePrefix: 'Blame',
  })
  const affectedSection = extractMarkdownSection(input.blameMd, 'Affected files and symbols')

  return {
    title: header.title,
    status: header.status,
    date: header.date,
    issueRef: header.issueRef,
    confidence: extractEnumField(input.blameMd, 'Confidence', BLAME_CONFIDENCES),
    blamedCommit: cleanOptionalValue(extractMetadataField(input.blameMd, 'Blamed commit')),
    originatingPr: extractUrlOrValueField(input.blameMd, 'Originating PR'),
    originatingFlowRunId: cleanOptionalValue(
      extractMetadataField(input.blameMd, 'Originating flow run'),
    ),
    originatingAuthor: cleanOptionalValue(
      extractMetadataField(input.blameMd, 'Originating author'),
    ),
    affectedFiles: extractAffectedFiles(affectedSection),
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
