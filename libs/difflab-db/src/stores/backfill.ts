import { createHash } from 'node:crypto'
import { localStore } from 'difflab-storage/local'
import { FlowArtifact } from 'difflab-templates'
import type { DifflabDb } from '../db.js'
import { LOCAL_ORGANIZATION_ID } from '../schema/common.js'
import { FlowRunModel, type FlowRunInput } from '../schema/metrics.js'

// Types -----------------------------------------------------------------------
/** Input to `parseFlowArtifactToRunInput` for converting one historical `FLOW.md` + `logs.jsonl` / `logs.txt` pair. */
export type FlowArtifactBackfillSource = {
  workspaceKey: string
  repoSlug: string
  slug: string
  flowMd: string
  logsJsonl?: string | null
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

/** Convert one parsed `FLOW.md` + optional `logs.jsonl` / `logs.txt` artifact into an idempotent `FlowRunInput`. */
export function parseFlowArtifactToRunInput(source: FlowArtifactBackfillSource): FlowRunInput {
  const id = deterministicBackfillFlowRunId(source.workspaceKey, source.repoSlug, source.slug)
  const artifact = FlowArtifact.parse({
    slug: source.slug,
    flowMd: source.flowMd,
    logsJsonl: source.logsJsonl,
    logsTxt: source.logsTxt,
    fallbackDateIso: source.fallbackDateIso,
  })
  const parsed = artifact.data
  const flowName = FlowRunModel.normalizeFlowName(parsed.rawFlowName)
  const status = FlowRunModel.mapArtifactStatus(parsed.rawStatus)

  const metricsJson: Record<string, unknown> = {
    backfilled: true,
    backfillVersion: 4,
    flowSlug: source.slug,
  }
  if (parsed.importedFrom) {
    metricsJson.imported = true
    metricsJson.importedFrom = parsed.importedFrom
  }
  if (parsed.legacySourcePath) {
    metricsJson.legacySourcePath = parsed.legacySourcePath
  }
  if (parsed.compatibilityNotes.length > 0) {
    metricsJson.compatibilityNotes = parsed.compatibilityNotes
  }
  if (parsed.stepsTotal > 0) {
    metricsJson.stepsTotal = parsed.stepsTotal
    metricsJson.stepsCompleted = parsed.stepsCompleted
  }
  if (status === 'succeeded' || parsed.implementChecked) {
    metricsJson.executed = 1
  }
  if (parsed.externalPrRef) {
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
    flowRev: parsed.flowRev,
    status,
    branchName: parsed.branchName,
    externalPrRef: parsed.externalPrRef,
    externalIssueRef: parsed.externalIssueRef,
    durationMs: status === 'running' ? null : parsed.durationMs,
    tokensInput: null,
    tokensOutput: null,
    tokensCached: null,
    costUsdMicros: null,
    metricsJson,
    startedAt: parsed.startedAt,
    endedAt: status === 'running' ? null : parsed.endedAt,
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
  const store = localStore.open(workspacesDir)
  const workspaceKeys = await store.listWorkspaceKeys()
  if (workspaceKeys.length === 0) {
    return { scanned: 0, inserted: 0, skipped: 0 }
  }

  const workspaces = await db.workspaces.listWorkspaces({
    organizationId: LOCAL_ORGANIZATION_ID,
    userId: null,
  })
  const wsByKey = new Map(workspaces.map((ws) => [ws.key, ws]))
  const remotesByWorkspaceKey = new Map(
    workspaces.map((ws) => [ws.key, new Map(ws.gitRemotes.map((r) => [r.slug, r.id]))]),
  )

  const runs: FlowRunInput[] = []
  for await (const artifact of store.iterateArtifacts({
    kind: 'flow',
    files: ['FLOW.md', 'logs.jsonl', 'logs.txt'],
  })) {
    const flowMd = artifact.files.find((f) => f.relativePath === 'FLOW.md')?.content
    if (!flowMd) continue
    // Dispatched sandbox jobs already record an authoritative bot-attributed flow_runs row via markJobCompleted.
    if (/^-\s+\*\*Job ID:\*\*\s*\S+/m.test(flowMd)) continue
    const logsJsonl = artifact.files.find((f) => f.relativePath === 'logs.jsonl')?.content ?? null
    const logsTxt = artifact.files.find((f) => f.relativePath === 'logs.txt')?.content ?? null
    const wsRecord = wsByKey.get(artifact.workspaceKey)
    const remoteBySlug = remotesByWorkspaceKey.get(artifact.workspaceKey)

    runs.push(
      parseFlowArtifactToRunInput({
        workspaceKey: artifact.workspaceKey,
        repoSlug: artifact.repoSlug,
        slug: artifact.slug,
        flowMd,
        logsJsonl,
        logsTxt,
        workspaceId: wsRecord?.id ?? null,
        gitRemoteId: remoteBySlug?.get(artifact.repoSlug) ?? null,
        fallbackDateIso: artifact.updatedAt,
      }),
    )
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
      existingMetrics?.backfilled === true && existingMetrics?.backfillVersion !== 4
    const needsFlowRename = existing.flowName !== run.flowName
    if (needsVersionUpgrade || needsFlowRename) {
      const mergedMetrics = needsVersionUpgrade
        ? { ...(existingMetrics ?? {}), ...(run.metricsJson ?? {}) }
        : existingMetrics
      await db.sqliteMetrics?.refreshBackfilledRun(run.id, {
        flowName: run.flowName,
        branchName: existing.branchName ?? run.branchName ?? null,
        externalPrRef: existing.externalPrRef ?? run.externalPrRef ?? null,
        externalIssueRef: existing.externalIssueRef ?? run.externalIssueRef ?? null,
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
