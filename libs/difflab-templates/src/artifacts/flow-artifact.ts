import type { z } from 'zod'
import { defineArtifact, type ArtifactParseContext } from '../artifact.js'
import {
  baseArtifactFrontmatterSchema,
  extractIssueRef,
  importProvenanceFrontmatterSchema,
  parseCommonArtifactHeader,
  parseSlugDateIso,
} from '../common.js'
import {
  cleanOptionalValue,
  cleanTemplateText,
  extractBodyMetadataField,
  extractFirstUrl,
  frontmatterOptionalSchema,
  parseLeadingFrontmatter,
} from '../markdown.js'
import { parseLogTimestamps } from './progress-log.js'

// Constants -------------------------------------------------------------------
const SLUG_DATE_PATTERN = /^(\d{2})(\d{2})(\d{2})-/
const HEX_DIGEST_PATTERN = /^[0-9a-f]+$/i
const PR_URL_PATTERN =
  /https:\/\/(?:github\.com\/[^\s"'`)>,]+\/pull\/\d+|gitlab\.com\/[^\s"'`)>,]+\/-\/merge_requests\/\d+)/i
const PR_HANDOFF_PATTERN =
  /pr_url\s*[:=]\s*["']?(https:\/\/(?:github\.com\/[^\s"'`)>,]+\/pull\/\d+|gitlab\.com\/[^\s"'`)>,]+\/-\/merge_requests\/\d+))["']?/i
const BRANCH_PATTERN = /(?:\*\*Branch:\*\*|\bbranch\s*[:=])\s*["'`]?([a-zA-Z0-9._/-]+)["'`]?/gi

/** Zod schema validating leading YAML frontmatter for native and imported `FLOW.md` artifacts. */
export const flowFrontmatterSchema = baseArtifactFrontmatterSchema.extend({
  ...importProvenanceFrontmatterSchema.shape,
  flow: frontmatterOptionalSchema,
  definition: frontmatterOptionalSchema,
  definition_sha256: frontmatterOptionalSchema,
  repository: frontmatterOptionalSchema,
  run_id: frontmatterOptionalSchema,
  started: frontmatterOptionalSchema,
  ended: frontmatterOptionalSchema,
})

// Types -----------------------------------------------------------------------
/** Validated YAML frontmatter shape for `FLOW.md` artifacts. */
export type FlowFrontmatter = z.infer<typeof flowFrontmatterSchema>

/** Raw contents of a single flow run artifact directory (`FLOW.md` plus optional `logs.jsonl` / `logs.txt`). */
export type FlowArtifactInput = {
  slug: string
  flowMd: string
  logsJsonl?: string | null
  logsTxt?: string | null
  fallbackDateIso?: string
}

/** Structured fields extracted purely from a `FLOW.md` artifact and optional `logs.txt` log. */
export type ParsedFlowArtifact = {
  title: string
  rawFlowName: string
  rawStatus: string
  flowRev: string | null
  branchName: string | null
  externalPrRef: string | null
  externalIssueRef: string | null
  stepsTotal: number
  stepsCompleted: number
  implementChecked: boolean
  startedAt: string
  endedAt: string | null
  durationMs: number | null
  importedFrom: string | null
  legacySourcePath: string | null
  compatibilityNotes: string[]
  logTimestamps: string[]
}

// API -------------------------------------------------------------------------
/** Parse a `FLOW.md` artifact (and optional sibling `logs.txt`) into structured metadata fields. */
export function parseFlowArtifact(
  input: FlowArtifactInput,
  context?: ArtifactParseContext<typeof flowFrontmatterSchema>,
): ParsedFlowArtifact {
  const { split, frontmatter: fm } =
    context ?? parseLeadingFrontmatter(input.flowMd, flowFrontmatterSchema)
  const { body } = split

  const slugFlowName = input.slug.replace(SLUG_DATE_PATTERN, '').split('-')[0] || 'flow'
  const header = parseCommonArtifactHeader(body, {
    slug: input.slug,
    titlePrefix: 'Flow run',
    fallbackTitle: slugFlowName,
    frontmatter: fm,
    alreadySplit: true,
  })
  const h1Match = /^#\s+(.+)$/m.exec(body)
  const flowHeadingMatch = /^#\s+Flow run:\s*(.+)$/m.exec(body)
  const rawFlowName = fm?.flow ?? cleanTemplateText(flowHeadingMatch?.[1]) ?? slugFlowName
  const title = fm?.title ?? cleanTemplateText(h1Match?.[1]) ?? `Flow run: ${rawFlowName}`
  const rawStatus = header.status ?? ''

  const flowRev = resolveFlowRevision(fm, body)
  const importedFrom =
    fm?.imported_from ?? cleanOptionalValue(extractBodyMetadataField(body, 'Imported from'))
  const legacySourcePath =
    fm?.legacy_source ?? cleanOptionalValue(extractBodyMetadataField(body, 'Legacy source'))
  const branchName = header.branchName ?? resolveFlowBranchFromBody(body)
  const externalPrRef =
    (fm?.pr ? extractFirstUrl(fm.pr) : null) ?? extractHandoffPrUrlFromBody(body)
  const externalIssueRef =
    (fm?.issue ? extractIssueRef(fm.issue, branchName, input.slug) : null) ??
    extractIssueRef(body, branchName, input.slug)

  const stepMatches = [...body.matchAll(/^- \[([ xX])\] \d+\./gm)]
  const stepsTotal = stepMatches.length
  const stepsCompleted = stepMatches.filter((m) => m[1]?.toLowerCase() === 'x').length
  const implementChecked = /^- \[[xX]\] \d+\.\s+(?:implement\b|\/spec\s+go\b)/m.test(body)

  const timing = resolveFlowTiming({
    slug: input.slug,
    rawStatus,
    fm,
    body,
    logsContent: input.logsJsonl ?? input.logsTxt,
    fallbackDateIso: input.fallbackDateIso,
  })
  const compatibilityNotes = resolveFlowCompatibilityNotes(fm, body)

  return {
    title,
    rawFlowName,
    rawStatus,
    flowRev,
    branchName,
    externalPrRef,
    externalIssueRef,
    stepsTotal,
    stepsCompleted,
    implementChecked,
    startedAt: timing.startedAt,
    endedAt: timing.endedAt,
    durationMs: timing.durationMs,
    importedFrom,
    legacySourcePath,
    compatibilityNotes,
    logTimestamps: timing.logTimestamps,
  }
}

/** Extract the handoff pull/merge request URL from a `FLOW.md` frontmatter or body, or `null` if absent. */
export function extractHandoffPrUrl(flowMd: string): string | null {
  const { split, frontmatter: fm } = parseLeadingFrontmatter(flowMd, flowFrontmatterSchema)
  const fmPrRef = fm?.pr ? extractFirstUrl(fm.pr) : null
  if (fmPrRef) return fmPrRef
  return extractHandoffPrUrlFromBody(split.body)
}

/**
 * First-class `FLOW.md` + `logs.txt` artifact contract built with `defineArtifact`.
 * Parses once into a queryable document exposing `data`, validated `frontmatter`, and semantic helper methods.
 */
export const FlowArtifact = defineArtifact({
  name: 'flow',
  frontmatterSchema: flowFrontmatterSchema,
  getMarkdown: (input: FlowArtifactInput) => input.flowMd,
  parse: parseFlowArtifact,
  methods: {
    /** Return true when the artifact status indicates an active/running flow. */
    isRunning: (parsed: ParsedFlowArtifact): boolean =>
      /running|in[_ -]?progress|active/i.test(parsed.rawStatus),
    /** Return true when the artifact was imported from a legacy workflow system. */
    isImported: (parsed: ParsedFlowArtifact): boolean => parsed.importedFrom !== null,
    /** Return true when the flow handoff links an external pull or merge request. */
    hasPr: (parsed: ParsedFlowArtifact): boolean => parsed.externalPrRef !== null,
    /** Return the fraction of checklist steps completed (`0..1`), or `null` when no steps exist. */
    completionRatio: (parsed: ParsedFlowArtifact): number | null =>
      parsed.stepsTotal > 0 ? parsed.stepsCompleted / parsed.stepsTotal : null,
  },
})

export { extractIssueRef, parseSlugDateIso } from '../common.js'
export { parseLogTimestamps } from './progress-log.js'

// Helpers ---------------------------------------------------------------------
function resolveFlowRevision(fm: FlowFrontmatter | null, body: string): string | null {
  if (fm?.definition_sha256 && HEX_DIGEST_PATTERN.test(fm.definition_sha256)) {
    return fm.definition_sha256
  }
  const revMatch = /^-\s+\*\*Definition SHA-256:\*\*\s*([0-9a-f]+)/im.exec(body)
  return revMatch?.[1]?.trim() ?? null
}

function resolveFlowBranchFromBody(body: string): string | null {
  for (const match of body.matchAll(BRANCH_PATTERN)) {
    const candidate = cleanOptionalValue(match[1])
    if (candidate && candidate.toLowerCase() !== 'auto') {
      return candidate
    }
  }
  return null
}

function resolveFlowTiming(input: {
  slug: string
  rawStatus: string
  fm: FlowFrontmatter | null
  body: string
  logsContent?: string | null
  fallbackDateIso?: string
}): {
  startedAt: string
  endedAt: string | null
  durationMs: number | null
  logTimestamps: string[]
} {
  const startedRaw =
    input.fm?.started ?? cleanOptionalValue(extractBodyMetadataField(input.body, 'Started'))
  const endedRaw =
    input.fm?.ended ?? cleanOptionalValue(extractBodyMetadataField(input.body, 'Ended'))
  const logTimestamps = parseLogTimestamps(input.logsContent ?? '')
  const explicitStarted = parseIsoOrNull(startedRaw)
  const explicitEnded = parseIsoOrNull(endedRaw)
  const fallbackIso =
    explicitStarted ??
    parseSlugDateIso(input.slug) ??
    input.fallbackDateIso ??
    new Date().toISOString()

  const isRunning = /running|in[_ -]?progress|active/i.test(input.rawStatus)
  const startedAt = logTimestamps[0] ?? fallbackIso
  const endedAt = isRunning
    ? null
    : (logTimestamps[logTimestamps.length - 1] ??
      explicitEnded ??
      input.fallbackDateIso ??
      startedAt)
  const durationMs =
    endedAt !== null
      ? Math.max(0, new Date(endedAt).getTime() - new Date(startedAt).getTime())
      : null

  return { startedAt, endedAt, durationMs, logTimestamps }
}

function parseIsoOrNull(raw: string | null): string | null {
  if (!raw || Number.isNaN(Date.parse(raw))) return null
  return new Date(raw).toISOString()
}

function resolveFlowCompatibilityNotes(fm: FlowFrontmatter | null, body: string): string[] {
  if (fm && fm.compatibility_notes.length > 0) {
    return fm.compatibility_notes
  }
  const compatNotesRaw = cleanOptionalValue(extractBodyMetadataField(body, 'Compatibility notes'))
  if (!compatNotesRaw) return []
  return compatNotesRaw
    .split(/\s*;\s*/)
    .map((note) => cleanOptionalValue(note))
    .filter((note): note is string => note !== null)
}

function extractHandoffPrUrlFromBody(body: string): string | null {
  const handoffLines = body
    .split(/\r?\n/)
    .filter((line) => /Result\/handoff|\*\*PR:\*\*/i.test(line))
  for (const line of handoffLines) {
    const explicit = PR_HANDOFF_PATTERN.exec(line)
    if (explicit?.[1]) return explicit[1]
  }
  for (const line of handoffLines) {
    const fallback = PR_URL_PATTERN.exec(line)
    if (fallback?.[0]) return fallback[0]
  }
  return null
}
