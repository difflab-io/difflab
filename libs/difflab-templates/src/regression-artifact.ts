import type { z } from 'zod'
import { defineArtifact, type ArtifactParseContext } from './artifact.js'
import { parseCommonArtifactHeader } from './common.js'
import {
  createFrontmatterEnumSchema,
  extractBodyMarkdownSection,
  extractBulletItems,
  parseLeadingFrontmatter,
} from './markdown.js'
import {
  parseEvidenceEntries,
  verificationFrontmatterSchema,
  type VerificationEvidenceEntry,
  type VerificationVerdict,
} from './verification-artifact.js'

// Constants -------------------------------------------------------------------
const REGRESSION_SCOPE_SOURCES: readonly RegressionScopeSource[] = [
  'e2e-suite',
  'capability-inference',
  'mixed',
]
const NONE_SENTINEL_PATTERN = /^none\.?$/i

/** Zod schema validating leading YAML frontmatter for regression report artifacts. */
export const regressionFrontmatterSchema = verificationFrontmatterSchema.extend({
  scope_source: createFrontmatterEnumSchema<RegressionScopeSource>(REGRESSION_SCOPE_SOURCES),
})

// Types -----------------------------------------------------------------------
/** Supported provenance modes describing how required baseline regression checks were selected. */
export type RegressionScopeSource = 'e2e-suite' | 'capability-inference' | 'mixed'

/** Validated YAML frontmatter shape for regression report artifacts. */
export type RegressionFrontmatter = z.infer<typeof regressionFrontmatterSchema>

/** Raw contents of a Difflab regression report artifact. */
export type RegressionArtifactInput = {
  slug?: string
  reportMd: string
}

/** Structured fields extracted purely from a `regression-report.md` document. */
export type ParsedRegressionArtifact = {
  title: string
  verdict: VerificationVerdict | null
  target: string | null
  revision: string | null
  verifier: string | null
  scopeSource: RegressionScopeSource | null
  scopeItems: string[]
  evidence: VerificationEvidenceEntry[]
  artifactsInspectedCount: number
  artifactPaths: string[]
  supplementalCount: number
  issues: string[]
}

// API -------------------------------------------------------------------------
/** Parse a regression report document into scope, inspected evidence entries, verdict, and issue lists. */
export function parseRegressionArtifact(
  input: RegressionArtifactInput,
  context?: ArtifactParseContext<typeof regressionFrontmatterSchema>,
): ParsedRegressionArtifact {
  const { split, frontmatter: fm } =
    context ?? parseLeadingFrontmatter(input.reportMd, regressionFrontmatterSchema)
  const { body } = split
  const header = parseCommonArtifactHeader(body, {
    slug: input.slug,
    titlePrefix: 'Regression',
    frontmatter: fm,
    alreadySplit: true,
  })

  const verdict = fm?.verdict ?? null
  const target = fm?.target ?? null
  const revision = fm?.revision ?? null
  const verifier = fm?.verifier ?? null
  const scopeSource = fm?.scope_source ?? null

  const scopeSection = extractBodyMarkdownSection(body, 'Scope')
  const scopeItems = extractBulletItems(scopeSection)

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
    scopeSource,
    scopeItems,
    evidence,
    artifactsInspectedCount: inspectedEntries.length,
    artifactPaths,
    supplementalCount,
    issues,
  }
}

/**
 * First-class baseline regression report artifact contract built with `defineArtifact`.
 * Parses once into a queryable document exposing scope discovery, inspected evidence, and gate helpers.
 */
export const RegressionArtifact = defineArtifact({
  name: 'regression-report',
  frontmatterSchema: regressionFrontmatterSchema,
  getMarkdown: (input: RegressionArtifactInput) => input.reportMd,
  parse: parseRegressionArtifact,
  methods: {
    /** Return true only when `verdict` is `pass`, at least one scope check is declared, and at least one artifact was inspected. */
    isPassed: (parsed: ParsedRegressionArtifact): boolean =>
      parsed.verdict === 'pass' &&
      parsed.scopeItems.length > 0 &&
      parsed.artifactsInspectedCount > 0,
    /** Return true when at least one regression evidence entry includes an artifact path and observed notes. */
    hasInspectedArtifacts: (parsed: ParsedRegressionArtifact): boolean =>
      parsed.artifactsInspectedCount > 0,
    /** Return true when one or more non-empty issues or limits are recorded. */
    hasIssues: (parsed: ParsedRegressionArtifact): boolean => parsed.issues.length > 0,
  },
})
