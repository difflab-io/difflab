import { defineArtifact } from './artifact.js'
import { cleanOptionalValue, cleanTemplateText, extractMetadataField } from './markdown.js'
import { parseLogTimestamps } from './progress-log.js'

// Constants -------------------------------------------------------------------
const SLUG_DATE_PATTERN = /^(\d{2})(\d{2})(\d{2})-/
const PR_URL_PATTERN =
  /https:\/\/(?:github\.com\/[^\s"'`)>,]+\/pull\/\d+|gitlab\.com\/[^\s"'`)>,]+\/-\/merge_requests\/\d+)/i
const PR_HANDOFF_PATTERN =
  /pr_url\s*[:=]\s*["']?(https:\/\/(?:github\.com\/[^\s"'`)>,]+\/pull\/\d+|gitlab\.com\/[^\s"'`)>,]+\/-\/merge_requests\/\d+))["']?/i
const ISSUE_REF_PATTERN = /\b([A-Z]{2,10}-\d+)\b/g
const IGNORED_ISSUE_PREFIXES = new Set([
  'SHA',
  'UTF',
  'ISO',
  'RFC',
  'HTTP',
  'TLS',
  'SSL',
  'AES',
  'RSA',
  'OIDC',
  'HTML',
  'CSS',
  'JSON',
  'YAML',
  'UUID',
  'POSIX',
  'ASCII',
])
const BRANCH_PATTERN = /(?:\*\*Branch:\*\*|\bbranch\s*[:=])\s*["'`]?([a-zA-Z0-9._/-]+)["'`]?/gi
const LOWERCASE_TEAM_ISSUE_PATTERN = /(?:^|[^a-z0-9])((?:diff|clo|hype|read|oh)-\d+)\b/i

// Types -----------------------------------------------------------------------
/** Raw contents of a single flow run artifact directory (`FLOW.md` plus optional `logs.txt`). */
export type FlowArtifactInput = {
  slug: string
  flowMd: string
  logsTxt?: string | null
  fallbackDateIso?: string
}

/** Structured fields extracted purely from a `FLOW.md` artifact and optional `logs.txt` log. */
export type ParsedFlowArtifact = {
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
export function parseFlowArtifact(input: FlowArtifactInput): ParsedFlowArtifact {
  const titleMatch = /^#\s+Flow run:\s*(.+)$/m.exec(input.flowMd)
  const slugFlowName = input.slug.replace(SLUG_DATE_PATTERN, '').split('-')[0] || 'flow'
  const rawFlowName = cleanTemplateText(titleMatch?.[1]) ?? slugFlowName

  const rawStatus = cleanTemplateText(extractMetadataField(input.flowMd, 'Status')) ?? ''

  const revMatch = /^-\s+\*\*Definition SHA-256:\*\*\s*([0-9a-f]+)/im.exec(input.flowMd)
  const flowRev = revMatch?.[1]?.trim() ?? null

  const startedRaw = cleanOptionalValue(extractMetadataField(input.flowMd, 'Started'))
  const endedRaw = cleanOptionalValue(extractMetadataField(input.flowMd, 'Ended'))
  const importedFrom = cleanOptionalValue(extractMetadataField(input.flowMd, 'Imported from'))
  const legacySourcePath = cleanOptionalValue(extractMetadataField(input.flowMd, 'Legacy source'))
  const compatNotesRaw = cleanOptionalValue(
    extractMetadataField(input.flowMd, 'Compatibility notes'),
  )

  let branchName: string | null = null
  for (const match of input.flowMd.matchAll(BRANCH_PATTERN)) {
    const candidate = cleanOptionalValue(match[1])
    if (candidate && candidate.toLowerCase() !== 'auto') {
      branchName = candidate
      break
    }
  }

  const externalPrRef = extractHandoffPrUrl(input.flowMd)
  const externalIssueRef = extractIssueRef(input.flowMd, branchName, input.slug)

  const stepMatches = [...input.flowMd.matchAll(/^- \[([ xX])\] \d+\./gm)]
  const stepsTotal = stepMatches.length
  const stepsCompleted = stepMatches.filter((m) => m[1]?.toLowerCase() === 'x').length
  const implementChecked = /^- \[[xX]\] \d+\.\s+(?:implement\b|\/spec\s+go\b)/m.test(input.flowMd)

  const logTimestamps = parseLogTimestamps(input.logsTxt ?? '')
  const explicitStarted =
    startedRaw && !Number.isNaN(Date.parse(startedRaw)) ? new Date(startedRaw).toISOString() : null
  const explicitEnded =
    endedRaw && !Number.isNaN(Date.parse(endedRaw)) ? new Date(endedRaw).toISOString() : null
  const fallbackIso =
    explicitStarted ??
    parseSlugDateIso(input.slug) ??
    input.fallbackDateIso ??
    new Date().toISOString()

  const isRunning = /running|in[_ -]?progress|active/i.test(rawStatus)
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

  const compatibilityNotes = compatNotesRaw
    ? compatNotesRaw
        .split(/\s*;\s*/)
        .map((note) => cleanOptionalValue(note))
        .filter((note): note is string => note !== null)
    : []

  return {
    rawFlowName,
    rawStatus,
    flowRev,
    branchName,
    externalPrRef,
    externalIssueRef,
    stepsTotal,
    stepsCompleted,
    implementChecked,
    startedAt,
    endedAt,
    durationMs,
    importedFrom,
    legacySourcePath,
    compatibilityNotes,
    logTimestamps,
  }
}

/** Extract the handoff pull/merge request URL from a `FLOW.md` body, or `null` if absent. */
export function extractHandoffPrUrl(flowMd: string): string | null {
  const handoffLines = flowMd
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

/** Extract the first non-technical issue identifier (`TEAM-123`) from text, branch name, or slug. */
export function extractIssueRef(
  text: string,
  branchName: string | null = null,
  slug: string | null = null,
): string | null {
  for (const match of text.matchAll(ISSUE_REF_PATTERN)) {
    const token = match[1]
    if (!token) continue
    const prefix = token.split('-')[0] ?? ''
    if (IGNORED_ISSUE_PREFIXES.has(prefix)) continue
    return token
  }
  for (const candidate of [branchName, slug, text]) {
    if (!candidate) continue
    const m = LOWERCASE_TEAM_ISSUE_PATTERN.exec(candidate)
    if (m?.[1]) return m[1].toUpperCase()
  }
  return null
}

/** Parse a leading `YYMMDD-` slug prefix into a noon-UTC ISO timestamp, or `null` if absent. */
export function parseSlugDateIso(slug: string): string | null {
  const match = SLUG_DATE_PATTERN.exec(slug)
  if (!match) return null
  const [, yy, mm, dd] = match
  const iso = `20${yy}-${mm}-${dd}T12:00:00.000Z`
  return Number.isNaN(Date.parse(iso)) ? null : iso
}

/**
 * First-class `FLOW.md` + `logs.txt` artifact contract built with `defineArtifact`.
 * Parses once into a queryable document exposing `data` plus semantic helper methods.
 */
export const FlowArtifact = defineArtifact({
  name: 'flow',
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

export { parseLogTimestamps } from './progress-log.js'
