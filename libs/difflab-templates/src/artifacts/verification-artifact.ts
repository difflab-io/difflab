import type { z } from 'zod'
import { defineArtifact, type ArtifactParseContext } from '../artifact.js'
import { baseArtifactFrontmatterSchema, parseCommonArtifactHeader } from '../common.js'
import {
  createFrontmatterEnumSchema,
  frontmatterOptionalSchema,
  parseLeadingFrontmatter,
} from '../markdown.js'

// Constants -------------------------------------------------------------------
const VERIFICATION_VERDICTS: readonly VerificationVerdict[] = ['pass', 'fail', 'blocked']
const VERIFICATION_KINDS: readonly VerificationKind[] = ['verification', 'regression']
const VERIFICATION_SCOPE_SOURCES: readonly VerificationScopeSource[] = [
  'acceptance-criteria',
  'e2e-suite',
  'capability-inference',
  'mixed',
]
const GIT_SHA_PATTERN = /^[0-9a-f]{7,40}$/

/** Zod schema validating leading YAML frontmatter for verification and regression reports. */
export const verificationFrontmatterSchema = baseArtifactFrontmatterSchema
  .pick({ title: true })
  .extend({
    verdict: createFrontmatterEnumSchema<VerificationVerdict>(VERIFICATION_VERDICTS),
    kind: createFrontmatterEnumSchema<VerificationKind>(VERIFICATION_KINDS),
    target: frontmatterOptionalSchema,
    revision: frontmatterOptionalSchema,
    verifier: frontmatterOptionalSchema,
    scope_source: createFrontmatterEnumSchema<VerificationScopeSource>(VERIFICATION_SCOPE_SOURCES),
  })

// Types -----------------------------------------------------------------------
/** Supported verdicts declared by `verification-report.md`. */
export type VerificationVerdict = 'pass' | 'fail' | 'blocked'

/** Supported report kinds declared by `verification-report.md`. */
export type VerificationKind = 'verification' | 'regression'

/** Supported scope discovery modes declared by `verification-report.md`. */
export type VerificationScopeSource =
  'acceptance-criteria' | 'e2e-suite' | 'capability-inference' | 'mixed'

/** Validated YAML frontmatter shape for verification report artifacts. */
export type VerificationFrontmatter = z.infer<typeof verificationFrontmatterSchema>

/** Raw contents of a Difflab verification or regression report artifact. */
export type VerificationArtifactInput = {
  slug?: string
  reportMd: string
}

/** Structured frontmatter metadata extracted purely from a `verification-report.md` document. */
export type ParsedVerificationArtifact = {
  title: string
  verdict: VerificationVerdict | null
  kind: VerificationKind | null
  target: string | null
  revision: string | null
  verifier: string | null
  scopeSource: VerificationScopeSource | null
}

// API -------------------------------------------------------------------------
/** Parse a verification or regression report's leading YAML frontmatter and title. */
export function parseVerificationArtifact(
  input: VerificationArtifactInput,
  context?: ArtifactParseContext<typeof verificationFrontmatterSchema>,
): ParsedVerificationArtifact {
  const { split, frontmatter: fm } =
    context ?? parseLeadingFrontmatter(input.reportMd, verificationFrontmatterSchema)
  const header = parseCommonArtifactHeader(split.body, {
    slug: input.slug,
    titlePrefix: 'Verification',
    frontmatter: fm,
    alreadySplit: true,
  })

  return {
    title: header.title,
    verdict: fm?.verdict ?? null,
    kind: fm?.kind ?? null,
    target: fm?.target ?? null,
    revision: fm?.revision ?? null,
    verifier: fm?.verifier ?? null,
    scopeSource: fm?.scope_source ?? null,
  }
}

/**
 * First-class verification and regression report artifact contract built with `defineArtifact`.
 * Validates leading YAML frontmatter without brittle body-markdown scraping.
 */
export const VerificationArtifact = defineArtifact({
  name: 'verification-report',
  frontmatterSchema: verificationFrontmatterSchema,
  getMarkdown: (input: VerificationArtifactInput) => input.reportMd,
  parse: parseVerificationArtifact,
  methods: {
    /** Return true when `verdict` is `pass`. */
    isPassed: (parsed: ParsedVerificationArtifact): boolean => parsed.verdict === 'pass',
    /** Return true when `kind` is `regression`. */
    isRegression: (parsed: ParsedVerificationArtifact): boolean => parsed.kind === 'regression',
    /** Return true when the report revision is missing, uncommitted (`working-tree`), or does not match `headSha`. */
    isStaleForRevision: (parsed: ParsedVerificationArtifact, headSha: string): boolean => {
      const normalizedHead = headSha.trim().toLowerCase()
      const normalizedRevision = parsed.revision?.trim().toLowerCase() ?? ''
      if (!GIT_SHA_PATTERN.test(normalizedHead) || !GIT_SHA_PATTERN.test(normalizedRevision)) {
        return true
      }
      return !(
        normalizedHead.startsWith(normalizedRevision) ||
        normalizedRevision.startsWith(normalizedHead)
      )
    },
  },
})
