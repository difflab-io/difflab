import {
  deterministicBackfillFlowRunId,
  parseFlowArtifactToRunInput,
  type DifflabDb,
  type FlowRunInput,
} from 'difflab-db'
import { resolveStorageOwner } from '../api/services/artifacts.js'
import type { ObjectStorageAdapter } from '../storage/adapter.js'
import { buildArtifactObjectKey } from '../storage/keys.js'

// Types -----------------------------------------------------------------------
/** Summary returned by `backfillCloudFlowRunsFromArtifacts`. */
export type CloudFlowBackfillResult = {
  scanned: number
  inserted: number
  skipped: number
}

// API -------------------------------------------------------------------------
/**
 * Idempotently backfill pre-existing cloud `artifacts` (`kind = 'flow'`) into PostgreSQL
 * `flow_runs` and `metrics_rollups` without requiring a manual CLI command.
 * Checks existing `flow_runs` IDs first so already-backfilled orgs perform zero object-storage reads.
 */
export async function backfillCloudFlowRunsFromArtifacts(
  db: DifflabDb,
  storage: ObjectStorageAdapter | null,
  organizationId: string,
): Promise<CloudFlowBackfillResult> {
  const org = await db.organizations.getOrganizationById(organizationId)
  if (!org) return { scanned: 0, inserted: 0, skipped: 0 }

  const workspaces = await db.workspaces.listWorkspaces({
    organizationId,
    userId: null,
  })
  const wsByKey = new Map(workspaces.map((ws) => [ws.key, ws]))

  const flowArtifacts = (
    await Promise.all(
      workspaces.map((ws) =>
        db.artifacts.listArtifacts({
          organizationId,
          workspaceKey: ws.key,
          kind: 'flow',
        }),
      ),
    )
  ).flat()
  if (flowArtifacts.length === 0) {
    return { scanned: 0, inserted: 0, skipped: 0 }
  }

  // Only read object storage for artifacts whose deterministic flow_run ID is not yet recorded.
  const missing: Array<{ record: (typeof flowArtifacts)[number]; id: string }> = []
  for (const record of flowArtifacts) {
    const id = deterministicBackfillFlowRunId(record.workspaceKey, record.repoSlug, record.slug)
    const existing = await db.metrics.getFlowRunById(organizationId, id)
    if (!existing) {
      missing.push({ record, id })
    }
  }

  if (missing.length === 0) {
    return { scanned: flowArtifacts.length, inserted: 0, skipped: flowArtifacts.length }
  }

  const toInsert: FlowRunInput[] = []
  for (const { record } of missing) {
    const owner = resolveStorageOwner(org, record.createdByUserId)
    const wsRecord = wsByKey.get(record.workspaceKey)
    const remote = wsRecord?.gitRemotes.find((r) => r.slug === record.repoSlug)

    let flowMd = `# Flow run: ${record.title || record.slug}\n- **Status:** ${record.status}\n`
    let logsTxt: string | null = null

    if (storage) {
      const flowFile = record.files.find((f) => f.relativePath === 'FLOW.md')
      if (flowFile) {
        const key = buildArtifactObjectKey({
          owner,
          workspaceKey: record.workspaceKey,
          repoSlug: record.repoSlug,
          kind: record.kind,
          slug: record.slug,
          relativePath: flowFile.relativePath,
        })
        const content = await storage.getObjectText(key).catch(() => null)
        if (content) flowMd = content
      }
      const logsFile = record.files.find((f) => f.relativePath === 'logs.txt')
      if (logsFile) {
        const key = buildArtifactObjectKey({
          owner,
          workspaceKey: record.workspaceKey,
          repoSlug: record.repoSlug,
          kind: record.kind,
          slug: record.slug,
          relativePath: logsFile.relativePath,
        })
        logsTxt = await storage.getObjectText(key).catch(() => null)
      }
    }

    toInsert.push(
      parseFlowArtifactToRunInput({
        workspaceKey: record.workspaceKey,
        repoSlug: record.repoSlug,
        slug: record.slug,
        flowMd,
        logsTxt,
        workspaceId: record.workspaceId,
        gitRemoteId: remote?.id ?? null,
        fallbackDateIso: record.updatedAt,
        executorId: record.createdByUserId,
        attributedUserId: record.createdByUserId,
      }),
    )
  }

  const result = await db.metrics.recordFlowRuns(organizationId, toInsert)
  return {
    scanned: flowArtifacts.length,
    inserted: result.acceptedIds.length,
    skipped: flowArtifacts.length - result.acceptedIds.length,
  }
}
