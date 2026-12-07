import {
  OrganizationNotFoundError,
  WorkspaceNotFoundError,
  type ArtifactKind,
  type ArtifactRecord,
  type Organization,
} from 'difflab-db'
import { createAppLogger, type ILogLayer } from 'utils/logx'
import type { AuthenticatedSession } from '../../auth/index.js'
import { getWebRuntime } from '../../runtime.js'
import { buildArtifactObjectKey, type StorageOwnerScope } from '../../storage/keys.js'
import { listLocalWorkspaceArtifacts, readLocalArtifactDetail } from '../../storage/local-fs.js'
import type { ApiArtifactDetail, ApiArtifactSummary } from '../dtos/artifacts.js'

// Types -----------------------------------------------------------------------
/** Query filters for listing workspace artifacts. */
export type ArtifactListQuery = {
  readonly kind?: ArtifactKind
  readonly repoSlug?: string
  readonly createdByUserId?: string
  readonly status?: string
  readonly query?: string
}

/** Injectable configuration for `ArtifactService`. */
export type ArtifactServiceOptions = {
  logger?: ILogLayer
}

// API -------------------------------------------------------------------------
/** Unified artifact reader serving both local filesystem mode and cloud PostgreSQL + object storage mode. */
export class ArtifactService {
  private readonly logger: ILogLayer

  constructor(options: ArtifactServiceOptions = {}) {
    this.logger = options.logger ?? createAppLogger(['web', 'api', 'artifacts'])
  }

  async list(
    session: AuthenticatedSession,
    workspaceKey: string,
    filter: ArtifactListQuery = {},
  ): Promise<ApiArtifactSummary[]> {
    const runtime = getWebRuntime()
    const db = await runtime.getDb()
    const workspace = await db.workspaces.getWorkspaceById(workspaceKey, {
      organizationId: session.organizationId,
      userId: session.userId,
    })

    if (runtime.config.mode === 'local') {
      return await listLocalWorkspaceArtifacts(runtime.config.paths.workspaces, workspace.key, {
        kind: filter.kind,
        repoSlug: filter.repoSlug,
        status: filter.status,
        query: filter.query,
      })
    }

    const records = await db.artifacts.listArtifacts({
      organizationId: session.organizationId,
      workspaceKey: workspace.key,
      kind: filter.kind,
      repoSlug: filter.repoSlug,
      createdByUserId: filter.createdByUserId,
      status: filter.status,
      query: filter.query,
    })
    this.logger
      .withMetadata({
        organization: session.organizationId,
        workspace_key: workspace.key,
        count: records.length,
      })
      .debug('api.artifacts.listed')
    return records.map(toSummary)
  }

  async listForOrganization(
    organizationId: string,
    workspaceKey: string,
    filter: ArtifactListQuery = {},
  ): Promise<ApiArtifactSummary[]> {
    const runtime = getWebRuntime()
    if (runtime.config.mode === 'local') {
      return await listLocalWorkspaceArtifacts(runtime.config.paths.workspaces, workspaceKey, {
        kind: filter.kind,
        repoSlug: filter.repoSlug,
        status: filter.status,
        query: filter.query,
      })
    }
    const db = await runtime.getDb()
    const records = await db.artifacts.listArtifacts({
      organizationId,
      workspaceKey,
      kind: filter.kind,
      repoSlug: filter.repoSlug,
      createdByUserId: filter.createdByUserId,
      status: filter.status,
      query: filter.query,
    })
    return records.map(toSummary)
  }

  async getDetail(
    session: AuthenticatedSession,
    input: {
      workspaceKey: string
      kind: ArtifactKind
      repoSlug: string
      slug: string
      createdByUserId?: string
    },
  ): Promise<ApiArtifactDetail> {
    const runtime = getWebRuntime()
    const db = await runtime.getDb()
    const workspace = await db.workspaces.getWorkspaceById(input.workspaceKey, {
      organizationId: session.organizationId,
      userId: session.userId,
    })

    if (runtime.config.mode === 'local') {
      const detail = await readLocalArtifactDetail(
        runtime.config.paths.workspaces,
        workspace.key,
        input.kind,
        input.repoSlug,
        input.slug,
      )
      if (!detail) throw new WorkspaceNotFoundError(`${input.kind}/${input.slug}`)
      return detail
    }

    const detail = await this.getDetailForOrganization(session.organizationId, {
      ...input,
      workspaceKey: workspace.key,
    })
    if (!detail) throw new WorkspaceNotFoundError(`${input.kind}/${input.slug}`)
    return detail
  }

  async getDetailForOrganization(
    organizationId: string,
    input: {
      workspaceKey: string
      kind: ArtifactKind
      repoSlug: string
      slug: string
      createdByUserId?: string
    },
  ): Promise<ApiArtifactDetail | null> {
    const runtime = getWebRuntime()
    if (runtime.config.mode === 'local') {
      return await readLocalArtifactDetail(
        runtime.config.paths.workspaces,
        input.workspaceKey,
        input.kind,
        input.repoSlug,
        input.slug,
      )
    }

    const db = await runtime.getDb()
    const org = await db.organizations.getOrganizationById(organizationId)
    if (!org) throw new OrganizationNotFoundError(organizationId)

    const record = await db.artifacts.getArtifact({
      organizationId: org.id,
      workspaceKey: input.workspaceKey,
      repoSlug: input.repoSlug,
      kind: input.kind,
      slug: input.slug,
      createdByUserId: input.createdByUserId,
    })
    if (!record) return null

    const storage = await runtime.getStorage()
    const owner = resolveStorageOwner(org, record.createdByUserId)
    const files: Array<{ relativePath: string; content: string; sizeBytes: number }> = []

    for (const fileEntry of record.files) {
      const key = buildArtifactObjectKey({
        owner,
        workspaceKey: record.workspaceKey,
        repoSlug: record.repoSlug,
        kind: record.kind,
        slug: record.slug,
        relativePath: fileEntry.relativePath,
      })
      const content = storage ? ((await storage.getObjectText(key)) ?? '') : ''
      files.push({
        relativePath: fileEntry.relativePath,
        content,
        sizeBytes: fileEntry.sizeBytes,
      })
    }

    return {
      ...toSummary(record),
      files,
    }
  }
}

/** Resolve the immutable UUID `StorageOwnerScope` for an organization and artifact creator. */
export function resolveStorageOwner(org: Organization, userId: string): StorageOwnerScope {
  if (org.kind === 'personal') {
    return { kind: 'personal', userId: org.ownerUserId ?? userId }
  }
  return { kind: 'org', organizationId: org.id, userId }
}

// Helpers ---------------------------------------------------------------------
function toSummary(record: ArtifactRecord): ApiArtifactSummary {
  return {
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
  }
}
