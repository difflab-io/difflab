import {
  OrganizationNotFoundError,
  WorkspaceValidationError,
  type ArtifactRecord,
  type Organization,
} from 'difflab-db'
import { createAppLogger, type ILogLayer } from 'utils/logx'
import type { AuthenticatedSession } from '../../auth/index.js'
import { getWebRuntime } from '../../runtime.js'
import { remoteStore } from 'difflab-storage/remote'
import type { ApiArtifactSummary } from '../dtos/artifacts.js'
import type {
  SyncCommitRequest,
  SyncCommitResponse,
  SyncPlanRequest,
  SyncPlanResponse,
} from '../dtos/sync.js'
import { resolveStorageOwner } from './artifacts.js'

// Types -----------------------------------------------------------------------
/** Error thrown when remote sync is requested in local mode or without configured object storage. */
export class SyncNotImplementedError extends Error {
  constructor(message = 'Remote sync is not enabled in local mode or without object storage') {
    super(message)
    this.name = 'SyncNotImplementedError'
  }
}

/** Error thrown when `/sync/commit` references an object that was not uploaded to storage. */
export class SyncMissingObjectError extends Error {
  constructor(key: string) {
    super(`Uploaded object not found in storage: ${key}`)
    this.name = 'SyncMissingObjectError'
  }
}

/** Injectable configuration for `SyncService`. */
export type SyncServiceOptions = {
  logger?: ILogLayer
}

// API -------------------------------------------------------------------------
/** Brokered two-way artifact sync service enforcing org isolation and UUID-prefixed presigned URLs. */
export class SyncService {
  private readonly logger: ILogLayer

  constructor(options: SyncServiceOptions = {}) {
    this.logger = options.logger ?? createAppLogger(['difflab', 'web', 'api', 'sync'])
  }

  async plan(
    session: AuthenticatedSession,
    workspaceKey: string,
    input: SyncPlanRequest,
  ): Promise<SyncPlanResponse> {
    const { db, storage, org, workspace, userId } = await this.resolveSyncContext(
      session,
      workspaceKey,
    )
    const owner = resolveStorageOwner(org, userId)

    const remoteArtifacts = await db.artifacts.listArtifacts({
      organizationId: org.id,
      workspaceKey: workspace.key,
      repoSlug: input.repoSlug,
      createdByUserId: userId,
    })

    const remoteFileMap = new Map<
      string,
      {
        kind: ArtifactRecord['kind']
        slug: string
        relativePath: string
        sha256: string
        sizeBytes: number
      }
    >()
    for (const artifact of remoteArtifacts) {
      for (const file of artifact.files) {
        const id = `${artifact.kind}/${artifact.slug}/${file.relativePath}`
        remoteFileMap.set(id, {
          kind: artifact.kind,
          slug: artifact.slug,
          relativePath: file.relativePath,
          sha256: file.sha256,
          sizeBytes: file.sizeBytes,
        })
      }
    }

    const uploads: SyncPlanResponse['uploads'] = []
    const downloads: SyncPlanResponse['downloads'] = []
    const conflicts: SyncPlanResponse['conflicts'] = []
    const unchanged: string[] = []
    const seenIds = new Set<string>()

    for (const localFile of input.files) {
      const id = `${localFile.kind}/${localFile.slug}/${localFile.relativePath}`
      seenIds.add(id)
      const remoteFile = remoteFileMap.get(id)

      if (!remoteFile) {
        const key = remoteStore.buildKey({
          owner,
          workspaceKey: workspace.key,
          repoSlug: input.repoSlug,
          kind: localFile.kind,
          slug: localFile.slug,
          relativePath: localFile.relativePath,
        })
        const signed = await storage.presignPut({
          key,
          contentType: guessContentType(localFile.relativePath),
          contentLength: localFile.sizeBytes,
        })
        uploads.push({
          kind: localFile.kind,
          slug: localFile.slug,
          relativePath: localFile.relativePath,
          key,
          url: signed.url,
          headers: signed.headers,
          expiresAt: signed.expiresAt,
        })
        continue
      }

      if (remoteFile.sha256 === localFile.sha256) {
        unchanged.push(id)
        continue
      }

      const localChanged = !localFile.baseSha256 || localFile.baseSha256 !== localFile.sha256
      const remoteChanged = !localFile.baseSha256 || localFile.baseSha256 !== remoteFile.sha256

      if (localChanged && remoteChanged && !input.prefer) {
        conflicts.push({
          kind: localFile.kind,
          slug: localFile.slug,
          relativePath: localFile.relativePath,
          localSha256: localFile.sha256,
          remoteSha256: remoteFile.sha256,
        })
        continue
      }

      const key = remoteStore.buildKey({
        owner,
        workspaceKey: workspace.key,
        repoSlug: input.repoSlug,
        kind: localFile.kind,
        slug: localFile.slug,
        relativePath: localFile.relativePath,
      })

      if (input.prefer === 'local' || (localChanged && !remoteChanged)) {
        const signed = await storage.presignPut({
          key,
          contentType: guessContentType(localFile.relativePath),
          contentLength: localFile.sizeBytes,
        })
        uploads.push({
          kind: localFile.kind,
          slug: localFile.slug,
          relativePath: localFile.relativePath,
          key,
          url: signed.url,
          headers: signed.headers,
          expiresAt: signed.expiresAt,
        })
      } else {
        const signed = await storage.presignGet({ key })
        downloads.push({
          kind: remoteFile.kind,
          slug: remoteFile.slug,
          relativePath: remoteFile.relativePath,
          sha256: remoteFile.sha256,
          sizeBytes: remoteFile.sizeBytes,
          key,
          url: signed.url,
          headers: signed.headers,
          expiresAt: signed.expiresAt,
        })
      }
    }

    for (const [id, remoteFile] of remoteFileMap.entries()) {
      if (seenIds.has(id)) continue
      const key = remoteStore.buildKey({
        owner,
        workspaceKey: workspace.key,
        repoSlug: input.repoSlug,
        kind: remoteFile.kind,
        slug: remoteFile.slug,
        relativePath: remoteFile.relativePath,
      })
      const signed = await storage.presignGet({ key })
      downloads.push({
        kind: remoteFile.kind,
        slug: remoteFile.slug,
        relativePath: remoteFile.relativePath,
        sha256: remoteFile.sha256,
        sizeBytes: remoteFile.sizeBytes,
        key,
        url: signed.url,
        headers: signed.headers,
        expiresAt: signed.expiresAt,
      })
    }

    this.logger
      .withMetadata({
        organization: org.id,
        workspace_key: workspace.key,
        uploads: uploads.length,
        downloads: downloads.length,
        conflicts: conflicts.length,
      })
      .debug('api.sync.planned')

    return { uploads, downloads, conflicts, unchanged }
  }

  async commit(
    session: AuthenticatedSession,
    workspaceKey: string,
    input: SyncCommitRequest,
  ): Promise<SyncCommitResponse> {
    const { db, storage, org, workspace, userId } = await this.resolveSyncContext(
      session,
      workspaceKey,
    )
    const owner = resolveStorageOwner(org, userId)
    const now = new Date().toISOString()

    // Verify all uploaded objects exist in storage before mutating PostgreSQL index.
    for (const artifact of input.artifacts) {
      for (const file of artifact.files) {
        const key = remoteStore.buildKey({
          owner,
          workspaceKey: workspace.key,
          repoSlug: input.repoSlug,
          kind: artifact.kind,
          slug: artifact.slug,
          relativePath: file.relativePath,
        })
        const head = await storage.headObject(key)
        if (!head) {
          throw new SyncMissingObjectError(key)
        }
      }
    }

    const committed: ApiArtifactSummary[] = []
    for (const artifact of input.artifacts) {
      const record = await db.artifacts.upsertArtifact({
        organizationId: org.id,
        workspaceId: workspace.id,
        workspaceKey: workspace.key,
        repoSlug: input.repoSlug,
        kind: artifact.kind,
        slug: artifact.slug,
        title: artifact.title,
        status: artifact.status,
        createdByUserId: userId,
        updatedByUserId: userId,
        files: artifact.files.map((file) => ({
          ...file,
          updatedAt: now,
        })),
      })
      committed.push({
        id: record.id,
        workspaceKey: record.workspaceKey,
        repoSlug: record.repoSlug,
        kind: record.kind,
        slug: record.slug,
        title: record.title,
        status: record.status,
        createdByUserId: record.createdByUserId,
        updatedAt: record.updatedAt,
        fileCount: record.files.length,
      })
    }

    let acceptedFlowRunIds: string[] = []
    if (input.flowRuns && input.flowRuns.length > 0) {
      const remote = workspace.gitRemotes.find((r) => r.slug === input.repoSlug)
      const needsDefaultBot = input.flowRuns.some(
        (run) =>
          (run.executorType === 'bot' ||
            (run.executorType === undefined && run.humanContribution === 'autonomous')) &&
          !run.executorId,
      )
      const defaultBot = needsDefaultBot ? await db.attribution.ensureDefaultBot(org.id) : null
      const orgMembers = await db.organizations.listMembers(org.id)
      const validUserIds = new Set<string>(orgMembers.map((m) => m.userId))
      if (org.ownerUserId) validUserIds.add(org.ownerUserId)
      const callerExists = validUserIds.has(userId) || Boolean(await db.users.getUserById(userId))
      if (callerExists) validUserIds.add(userId)
      const fallbackUserId = callerExists
        ? userId
        : (org.ownerUserId ?? orgMembers[0]?.userId ?? null)

      const orgTeams = await db.teams.listTeams(org.id)
      const validTeamIds = new Set<string>(orgTeams.map((t) => t.id))
      const defaultTeamId = orgTeams.find((t) => t.isDefault)?.id ?? orgTeams[0]?.id ?? null

      const resolveValidUserId = (candidate: string | null | undefined): string | null => {
        if (!candidate || candidate === 'local') return null
        return validUserIds.has(candidate) ? candidate : null
      }

      const drained = await db.metrics.recordFlowRuns(
        org.id,
        input.flowRuns.map((run) => {
          const executorType =
            run.executorType ?? (run.humanContribution === 'autonomous' ? 'bot' : 'human')
          const executorId =
            executorType === 'bot'
              ? run.executorId && run.executorId !== 'local'
                ? run.executorId
                : (defaultBot?.id ?? 'difflab-io')
              : (resolveValidUserId(run.executorId) ?? fallbackUserId ?? userId)
          const hasSubstantialHumanSteering =
            run.humanContribution === 'co_authored' || run.humanContribution === 'human_led'
          const rawExplicitOwner =
            run.ownerUserId !== undefined ? run.ownerUserId : run.attributedUserId
          const normalizedExplicitOwner =
            rawExplicitOwner === undefined
              ? undefined
              : rawExplicitOwner === null
                ? null
                : (resolveValidUserId(rawExplicitOwner) ?? fallbackUserId)

          let ownerType: 'user' | 'team'
          if (run.ownerType) {
            ownerType = run.ownerType
          } else if (normalizedExplicitOwner !== undefined) {
            ownerType = normalizedExplicitOwner ? 'user' : 'team'
          } else if (executorType === 'bot') {
            ownerType = hasSubstantialHumanSteering ? 'user' : 'team'
          } else {
            ownerType = run.humanContribution === 'autonomous' ? 'team' : 'user'
          }

          const ownerUserId =
            ownerType === 'user' ? (normalizedExplicitOwner ?? fallbackUserId) : null
          const ownerTeamId =
            ownerType === 'team'
              ? run.ownerTeamId && run.ownerTeamId !== 'team' && validTeamIds.has(run.ownerTeamId)
                ? run.ownerTeamId
                : defaultTeamId
              : null

          return {
            ...run,
            workspaceId: workspace.id,
            workspaceKey: workspace.key,
            gitRemoteId: remote?.id ?? null,
            repoSlug: input.repoSlug,
            executorType,
            executorId,
            ownerType,
            ownerUserId,
            ownerTeamId,
            attributedUserId: ownerUserId,
          }
        }),
      )
      acceptedFlowRunIds = drained.acceptedIds
    }

    this.logger
      .withMetadata({
        organization: org.id,
        workspace_key: workspace.key,
        committed: committed.length,
        flow_runs_accepted: acceptedFlowRunIds.length,
      })
      .debug('api.sync.committed')

    return { committed, acceptedFlowRunIds }
  }

  async prepareWorkspaceObjectTransfer(input: {
    sourceOrg: Organization
    targetOrg: Organization
    workspaceKey: string
    artifacts: ArtifactRecord[]
  }): Promise<{ cleanupSource: () => Promise<void>; cleanupTarget: () => Promise<void> }> {
    const runtime = getWebRuntime()
    const storage = await runtime.getStorage()
    const noop = async () => {}
    if (!storage || input.artifacts.length === 0) {
      return { cleanupSource: noop, cleanupTarget: noop }
    }

    const copiedKeys: Array<{ sourceKey: string; targetKey: string }> = []
    try {
      for (const artifact of input.artifacts) {
        const sourceOwner = resolveStorageOwner(input.sourceOrg, artifact.createdByUserId)
        const targetOwner = resolveStorageOwner(input.targetOrg, artifact.createdByUserId)
        for (const file of artifact.files) {
          const sourceKey = remoteStore.buildKey({
            owner: sourceOwner,
            workspaceKey: input.workspaceKey,
            repoSlug: artifact.repoSlug,
            kind: artifact.kind,
            slug: artifact.slug,
            relativePath: file.relativePath,
          })
          const targetKey = remoteStore.buildKey({
            owner: targetOwner,
            workspaceKey: input.workspaceKey,
            repoSlug: artifact.repoSlug,
            kind: artifact.kind,
            slug: artifact.slug,
            relativePath: file.relativePath,
          })
          if (sourceKey === targetKey) continue
          await storage.copyObject(sourceKey, targetKey)
          const verified = await storage.headObject(targetKey)
          if (!verified) {
            throw new SyncMissingObjectError(targetKey)
          }
          copiedKeys.push({ sourceKey, targetKey })
        }
      }
    } catch (error) {
      for (const pair of copiedKeys) {
        await storage.deleteObject(pair.targetKey).catch(() => undefined)
      }
      throw error
    }

    return {
      async cleanupSource() {
        for (const pair of copiedKeys) {
          await storage.deleteObject(pair.sourceKey)
        }
      },
      async cleanupTarget() {
        for (const pair of copiedKeys) {
          await storage.deleteObject(pair.targetKey).catch(() => undefined)
        }
      },
    }
  }

  private async resolveSyncContext(session: AuthenticatedSession, workspaceKey: string) {
    const runtime = getWebRuntime()
    if (runtime.config.mode === 'local') {
      throw new SyncNotImplementedError('Remote sync is disabled in local mode')
    }
    const storage = await runtime.getStorage()
    if (!storage) {
      throw new SyncNotImplementedError(
        'Object storage is not configured (set DIFFLAB_STORAGE_PROVIDER=s3 or gcs)',
      )
    }
    const db = await runtime.getDb()
    const org = await db.organizations.getOrganizationById(session.organizationId)
    if (!org) throw new OrganizationNotFoundError(session.organizationId)

    const workspace = await db.workspaces.getWorkspaceById(workspaceKey, {
      organizationId: org.id,
      userId: session.userId,
    })

    const userId = session.userId ?? org.ownerUserId
    if (!userId) {
      throw new WorkspaceValidationError(
        'Authenticated user UUID is required for sync (sign in via OIDC or pass x-difflab-user)',
      )
    }

    return { db, storage, org, workspace, userId }
  }
}

// Helpers ---------------------------------------------------------------------
function guessContentType(relativePath: string): string {
  if (relativePath.endsWith('.md')) return 'text/markdown; charset=utf-8'
  if (relativePath.endsWith('.yaml') || relativePath.endsWith('.yml')) {
    return 'application/yaml; charset=utf-8'
  }
  if (relativePath.endsWith('.json')) return 'application/json; charset=utf-8'
  return 'text/plain; charset=utf-8'
}
