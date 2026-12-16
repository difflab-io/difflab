import { defineArtifact } from './artifact.js'

// Constants -------------------------------------------------------------------
const LOG_TIMESTAMP_PATTERN = /^\[(\d{2})(\d{2})(\d{2})\s+(\d{2}):(\d{2}):(\d{2})\]:/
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
const BRANCH_PATTERN = /(?:\*\*Branch:\*\*|\bbranch\s*[:=])\s*["'`]?([a-zA-Z0-9._/-]+)["'`]?/i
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
  const rawFlowName = titleMatch?.[1]?.trim() || slugFlowName

  const statusMatch = /^-\s+\*\*Status:\*\*\s*(.+)$/m.exec(input.flowMd)
  const rawStatus = statusMatch?.[1]?.trim() ?? ''

  const revMatch = /^-\s+\*\*Definition SHA-256:\*\*\s*([0-9a-f]+)/im.exec(input.flowMd)
  const flowRev = revMatch?.[1]?.trim() ?? null

  const startedMatch = /^-\s+\*\*Started:\*\*\s*(\S+)/im.exec(input.flowMd)
  const endedMatch = /^-\s+\*\*Ended:\*\*\s*(\S+)/im.exec(input.flowMd)
  const importedFromMatch = /^-\s+\*\*Imported from:\*\*\s*(.+)$/im.exec(input.flowMd)
  const legacySourceMatch = /^-\s+\*\*Legacy source:\*\*\s*(.+)$/im.exec(input.flowMd)
  const compatNotesMatch = /^-\s+\*\*Compatibility notes:\*\*\s*(.+)$/im.exec(input.flowMd)

  const branchMatch = BRANCH_PATTERN.exec(input.flowMd)
  const rawBranch = branchMatch?.[1]?.trim() ?? null
  const branchName = rawBranch && rawBranch !== 'auto' ? rawBranch : null

  const externalPrRef = extractHandoffPrUrl(input.flowMd)
  const externalIssueRef = extractIssueRef(input.flowMd, branchName, input.slug)

  const stepMatches = [...input.flowMd.matchAll(/^- \[([ xX])\] \d+\./gm)]
  const stepsTotal = stepMatches.length
  const stepsCompleted = stepMatches.filter((m) => m[1]?.toLowerCase() === 'x').length
  const implementChecked = /^- \[[xX]\] \d+\.\s+(?:implement\b|\/spec\s+go\b)/m.test(input.flowMd)

  const logTimestamps = parseLogTimestamps(input.logsTxt ?? '')
  const explicitStarted =
    startedMatch?.[1] && !Number.isNaN(Date.parse(startedMatch[1]))
      ? new Date(startedMatch[1]).toISOString()
      : null
  const explicitEnded =
    endedMatch?.[1] && !Number.isNaN(Date.parse(endedMatch[1]))
      ? new Date(endedMatch[1]).toISOString()
      : null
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

  const importedFrom = importedFromMatch?.[1]?.trim() || null
  const legacySourcePath = legacySourceMatch?.[1]?.trim() || null
  const compatibilityNotes = compatNotesMatch?.[1]?.trim()
    ? compatNotesMatch[1]
        .trim()
        .split(/\s*;\s*/)
        .filter(Boolean)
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

/** Extract the first non-technical issue identifier (`TEAM-123`) from `FLOW.md`, branch name, or slug. */
export function extractIssueRef(
  flowMd: string,
  branchName: string | null = null,
  slug: string | null = null,
): string | null {
  for (const match of flowMd.matchAll(ISSUE_REF_PATTERN)) {
    const token = match[1]
    if (!token) continue
    const prefix = token.split('-')[0] ?? ''
    if (IGNORED_ISSUE_PREFIXES.has(prefix)) continue
    return token
  }
  for (const candidate of [branchName, slug, flowMd]) {
    if (!candidate) continue
    const m = LOWERCASE_TEAM_ISSUE_PATTERN.exec(candidate)
    if (m?.[1]) return m[1].toUpperCase()
  }
  return null
}

/** Parse `[YYMMDD HH:MM:SS]:` timestamp prefixes from a `logs.txt` body into UTC ISO strings. */
export function parseLogTimestamps(logsTxt: string): string[] {
  const result: string[] = []
  for (const line of logsTxt.split(/\r?\n/)) {
    const match = LOG_TIMESTAMP_PATTERN.exec(line.trim())
    if (!match) continue
    const [, yy, mm, dd, hh, mi, ss] = match
    const iso = `20${yy}-${mm}-${dd}T${hh}:${mi}:${ss}.000Z`
    if (!Number.isNaN(Date.parse(iso))) {
      result.push(iso)
    }
  }
  return result
}

/** Parse a leading `YYMMDD-` flow slug prefix into a noon-UTC ISO timestamp, or `null` if absent. */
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
