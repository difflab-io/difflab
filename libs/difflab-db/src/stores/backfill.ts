import { createHash } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { DifflabDb } from '../db.js'
import { LOCAL_ORGANIZATION_ID } from '../schema/common.js'
import type { FlowRunStatus } from '../schema/metrics.js'
import type { FlowRunInput } from './metrics-store.js'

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
const BRANCH_PATTERN = /\bbranch\s*[:=]\s*["']?([a-zA-Z0-9._/-]+)["']?/
const CANONICAL_FLOW_ALIASES: Readonly<Record<string, string>> = {
  'auto-plan': 'autoplan',
  'auto-spec': 'autospec',
  'auto-review': 'autoreview',
  'auto-merge': 'automerge',
  'auto-blame': 'autoblame',
}

// Types -----------------------------------------------------------------------
/** Input to `parseFlowArtifactToRunInput` for converting one historical `FLOW.md` + `logs.txt` pair. */
export type FlowArtifactBackfillSource = {
  workspaceKey: string
  repoSlug: string
  slug: string
  flowMd: string
  logsTxt?: string | null
  workspaceId?: string | null
  gitRemoteId?: string | null
  fallbackDateIso?: string
  executorId?: string
  attributedUserId?: string | null
}

/** Summary returned by `backfillLocalFlowRuns`. */
export type LocalFlowBackfillResult = {
  scanned: number
  inserted: number
  skipped: number
}

// API -------------------------------------------------------------------------
/** Normalize known hyphenated flow aliases (for example `auto-plan` -> `autoplan`). */
export function normalizeFlowName(raw: string): string {
  const normalized = raw.trim().toLowerCase()
  return CANONICAL_FLOW_ALIASES[normalized] ?? normalized
}

/** Deterministically derive a UUIDv5-shaped ID for a backfilled flow artifact so repeated imports dedupe. */
export function deterministicBackfillFlowRunId(
  workspaceKey: string,
  repoSlug: string,
  slug: string,
): string {
  const hex = createHash('sha256')
    .update(`difflab:flow-backfill:v1:${workspaceKey}:${repoSlug}:${slug}`)
    .digest('hex')
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `8${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join('-')
}

/** Parse one historical `FLOW.md` (and optional sibling `logs.txt`) into an idempotent `FlowRunInput`. */
export function parseFlowArtifactToRunInput(source: FlowArtifactBackfillSource): FlowRunInput {
  const id = deterministicBackfillFlowRunId(source.workspaceKey, source.repoSlug, source.slug)

  const titleMatch = /^#\s+Flow run:\s*(.+)$/m.exec(source.flowMd)
  const slugFlowName = source.slug.replace(SLUG_DATE_PATTERN, '').split('-')[0] || 'flow'
  const rawFlowName = titleMatch?.[1]?.trim() || slugFlowName
  const flowName = normalizeFlowName(rawFlowName)

  const statusMatch = /^-\s+\*\*Status:\*\*\s*(.+)$/m.exec(source.flowMd)
  const status = mapArtifactStatus(statusMatch?.[1]?.trim() ?? '')

  const revMatch = /^-\s+\*\*Definition SHA-256:\*\*\s*([0-9a-f]+)/im.exec(source.flowMd)
  const flowRev = revMatch?.[1]?.trim() ?? null

  const branchMatch = BRANCH_PATTERN.exec(source.flowMd)
  const rawBranch = branchMatch?.[1]?.trim() ?? null
  const branchName = rawBranch && rawBranch !== 'auto' ? rawBranch : null

  const externalPrRef = extractHandoffPrUrl(source.flowMd)

  const externalIssueRef = extractIssueRef(source.flowMd)

  const stepMatches = [...source.flowMd.matchAll(/^- \[([ xX])\] \d+\./gm)]
  const stepsTotal = stepMatches.length
  const stepsCompleted = stepMatches.filter((m) => m[1]?.toLowerCase() === 'x').length
  const implementChecked = /^- \[[xX]\] \d+\.\s+implement\b/m.test(source.flowMd)

  const logTimestamps = parseLogTimestamps(source.logsTxt ?? '')
  const fallbackIso =
    parseSlugDateIso(source.slug) ?? source.fallbackDateIso ?? new Date().toISOString()

  const startedAt = logTimestamps[0] ?? fallbackIso
  const endedAt =
    status === 'running'
      ? null
      : (logTimestamps[logTimestamps.length - 1] ?? source.fallbackDateIso ?? startedAt)
  const durationMs =
    endedAt !== null
      ? Math.max(0, new Date(endedAt).getTime() - new Date(startedAt).getTime())
      : null

  const metricsJson: Record<string, unknown> = {
    backfilled: true,
    backfillVersion: 2,
    flowSlug: source.slug,
  }
  if (stepsTotal > 0) {
    metricsJson.stepsTotal = stepsTotal
    metricsJson.stepsCompleted = stepsCompleted
  }
  if (status === 'succeeded' || implementChecked) {
    metricsJson.executed = 1
  }
  if (externalPrRef) {
    metricsJson.prsLinked = 1
  }

  return {
    id,
    workspaceId: source.workspaceId ?? null,
    workspaceKey: source.workspaceKey,
    gitRemoteId: source.gitRemoteId ?? null,
    repoSlug: source.repoSlug,
    executorType: 'human',
    executorId: source.executorId ?? 'local',
    ownerType: source.attributedUserId === null ? 'team' : 'user',
    ownerUserId: source.attributedUserId === null ? null : (source.attributedUserId ?? 'local'),
    ownerTeamId: source.attributedUserId === null ? 'team' : null,
    attributedUserId:
      source.attributedUserId === null ? null : (source.attributedUserId ?? 'local'),
    flowName,
    flowRev,
    status,
    executionEnvironment: 'local',
    triggerSource: 'cli',
    branchName,
    externalPrRef,
    externalIssueRef,
    durationMs,
    tokensInput: null,
    tokensOutput: null,
    tokensCached: null,
    costUsdMicros: null,
    metricsJson,
    startedAt,
    endedAt,
  }
}

/**
 * Scan `<workspacesDir>/<WORKSPACE>/<repoSlug>/flows/<slug>/FLOW.md` and idempotently backfill
 * historical flow runs into local SQLite `flow_runs` (`ON CONFLICT DO NOTHING`).
 */
export async function backfillLocalFlowRuns(
  db: DifflabDb,
  workspacesDir: string,
): Promise<LocalFlowBackfillResult> {
  const workspaceDirs = await safeReaddir(workspacesDir)
  if (workspaceDirs.length === 0) {
    return { scanned: 0, inserted: 0, skipped: 0 }
  }

  const workspaces = await db.workspaces.listWorkspaces({
    organizationId: LOCAL_ORGANIZATION_ID,
    userId: null,
  })
  const wsByKey = new Map(workspaces.map((ws) => [ws.key, ws]))

  const runs: FlowRunInput[] = []
  for (const wsKey of workspaceDirs) {
    const wsPath = join(workspacesDir, wsKey)
    if (!(await isDirectory(wsPath))) continue
    const wsRecord = wsByKey.get(wsKey)
    const remoteBySlug = new Map((wsRecord?.gitRemotes ?? []).map((r) => [r.slug, r.id]))

    const repoDirs = await safeReaddir(wsPath)
    for (const repoSlug of repoDirs) {
      const flowsPath = join(wsPath, repoSlug, 'flows')
      if (!(await isDirectory(flowsPath))) continue

      const runSlugs = await safeReaddir(flowsPath)
      for (const slug of runSlugs) {
        const flowMdPath = join(flowsPath, slug, 'FLOW.md')
        const flowMd = await safeReadText(flowMdPath)
        if (!flowMd) continue

        const logsTxt = await safeReadText(join(flowsPath, slug, 'logs.txt'))
        const fileStat = await stat(flowMdPath).catch(() => null)
        runs.push(
          parseFlowArtifactToRunInput({
            workspaceKey: wsKey,
            repoSlug,
            slug,
            flowMd,
            logsTxt,
            workspaceId: wsRecord?.id ?? null,
            gitRemoteId: remoteBySlug.get(repoSlug) ?? null,
            fallbackDateIso: fileStat?.mtime.toISOString(),
          }),
        )
      }
    }
  }

  if (runs.length === 0) {
    return { scanned: 0, inserted: 0, skipped: 0 }
  }

  const result = await db.metrics.recordFlowRuns(LOCAL_ORGANIZATION_ID, runs)

  // Refresh unsynced backfilled rows in-place when parser metadata or canonical flow aliases upgrade.
  for (const run of runs) {
    if (result.acceptedIds.includes(run.id)) continue
    const existing = await db.metrics.getFlowRunById(LOCAL_ORGANIZATION_ID, run.id)
    if (!existing || existing.syncedAt !== null) continue
    const existingMetrics = existing.metricsJson
      ? (JSON.parse(existing.metricsJson) as Record<string, unknown>)
      : null
    const needsVersionUpgrade =
      existingMetrics?.backfilled === true && existingMetrics?.backfillVersion !== 2
    const needsFlowRename = existing.flowName !== run.flowName
    if (needsVersionUpgrade || needsFlowRename) {
      const mergedMetrics = needsVersionUpgrade
        ? { ...(existingMetrics ?? {}), ...(run.metricsJson ?? {}) }
        : existingMetrics
      await db.sqliteMetrics?.refreshBackfilledRun(run.id, {
        flowName: run.flowName,
        externalPrRef: existing.externalPrRef ?? run.externalPrRef ?? null,
        metricsJson: mergedMetrics ? JSON.stringify(mergedMetrics) : null,
      })
    }
  }

  return {
    scanned: runs.length,
    inserted: result.acceptedIds.length,
    skipped: runs.length - result.acceptedIds.length,
  }
}

// Helpers ---------------------------------------------------------------------
function extractHandoffPrUrl(flowMd: string): string | null {
  const handoffLines = flowMd.split(/\r?\n/).filter((line) => /Result\/handoff/i.test(line))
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

function extractIssueRef(flowMd: string): string | null {
  for (const match of flowMd.matchAll(ISSUE_REF_PATTERN)) {
    const token = match[1]
    if (!token) continue
    const prefix = token.split('-')[0] ?? ''
    if (IGNORED_ISSUE_PREFIXES.has(prefix)) continue
    return token
  }
  return null
}
function mapArtifactStatus(raw: string): FlowRunStatus {
  const normalized = raw.toLowerCase()
  if (normalized === 'completed' || normalized === 'succeeded' || normalized === 'done') {
    return 'succeeded'
  }
  if (normalized === 'failed' || normalized === 'blocked' || normalized === 'error') {
    return 'failed'
  }
  if (normalized === 'cancelled' || normalized === 'canceled') {
    return 'cancelled'
  }
  return 'running'
}

function parseLogTimestamps(logsTxt: string): string[] {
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

function parseSlugDateIso(slug: string): string | null {
  const match = SLUG_DATE_PATTERN.exec(slug)
  if (!match) return null
  const [, yy, mm, dd] = match
  const iso = `20${yy}-${mm}-${dd}T12:00:00.000Z`
  return Number.isNaN(Date.parse(iso)) ? null : iso
}

async function safeReaddir(dirPath: string): Promise<string[]> {
  try {
    return await readdir(dirPath)
  } catch {
    return []
  }
}

async function isDirectory(targetPath: string): Promise<boolean> {
  try {
    const s = await stat(targetPath)
    return s.isDirectory()
  } catch {
    return false
  }
}

async function safeReadText(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf8')
  } catch {
    return null
  }
}
