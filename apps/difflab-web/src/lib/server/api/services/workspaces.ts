import {
  OrganizationNotFoundError,
  WorkspaceNotFoundError,
  WorkspaceTransferForbiddenError,
} from 'difflab-db'
import { createAppLogger, type ILogLayer } from 'utils/logx'
import { DifflabWebAuthError } from '../../../../errors.js'
import type { AuthenticatedSession } from '../../auth/index.js'
import { getWebRuntime } from '../../runtime.js'
import {
  workspaceDTO,
  workspaceGitRemoteDTO,
  type ApiWorkspace,
  type ApiWorkspaceGitRemote,
  type CreateWorkspaceRequest,
  type UpdateWorkspaceRequest,
} from '../dtos/workspaces.js'
import { SyncService } from './sync.js'

// Types -----------------------------------------------------------------------
/** Injectable configuration for `WorkspaceService`. */
export type WorkspaceServiceOptions = {
  logger?: ILogLayer
}

// API -------------------------------------------------------------------------
/** Domain service for organization-scoped workspace, visibility, namespace lookup, and transfer operations. */
export class WorkspaceService {
  private readonly logger: ILogLayer

  constructor(options: WorkspaceServiceOptions = {}) {
    this.logger = options.logger ?? createAppLogger(['difflab', 'web', 'api', 'workspaces'])
  }

  async list(session: AuthenticatedSession): Promise<ApiWorkspace[]> {
    const db = await getWebRuntime().getDb()
    const workspaces = await db.workspaces.listWorkspaces(toActor(session))
    this.logger
      .withMetadata({ organization: session.organizationId, count: workspaces.length })
      .debug('api.workspaces.listed')
    return workspaces.map(workspaceDTO.toDTO)
  }

  async create(
    session: AuthenticatedSession,
    input: CreateWorkspaceRequest,
  ): Promise<ApiWorkspace> {
    const db = await getWebRuntime().getDb()
    const workspace = await db.workspaces.createWorkspace(
      input.key,
      input.name,
      input.repositoryUrls,
      toActor(session),
      input.visibility,
    )
    this.logger
      .withMetadata({
        organization: session.organizationId,
        workspace_key: workspace.key,
        visibility: workspace.visibility,
        remotes: workspace.gitRemotes.length,
      })
      .debug('api.workspaces.created')
    return workspaceDTO.toDTO(workspace)
  }

  async get(session: AuthenticatedSession, key: string): Promise<ApiWorkspace> {
    const db = await getWebRuntime().getDb()
    const workspace = await db.workspaces.getWorkspaceById(key, toActor(session))
    this.logger
      .withMetadata({
        organization: session.organizationId,
        workspace_key: workspace.key,
        remotes: workspace.gitRemotes.length,
      })
      .debug('api.workspaces.fetched')
    return workspaceDTO.toDTO(workspace)
  }

  async update(
    session: AuthenticatedSession,
    key: string,
    input: UpdateWorkspaceRequest,
  ): Promise<ApiWorkspace> {
    const db = await getWebRuntime().getDb()
    const runtime = getWebRuntime()
    if (runtime.config.mode === 'cloud' && session.userId) {
      const role = await db.organizations.getMemberRole(session.organizationId, session.userId)
      if (role !== 'owner' && role !== 'admin') {
        throw new DifflabWebAuthError(
          'Only organization owners or admins can update workspaces',
          403,
        )
      }
    }
    const workspace = await db.workspaces.updateWorkspace(key, input, toActor(session))
    this.logger
      .withMetadata({
        organization: session.organizationId,
        workspace_key: workspace.key,
        visibility: workspace.visibility,
      })
      .debug('api.workspaces.updated')
    return workspaceDTO.toDTO(workspace)
  }

  async getByHandle(
    session: AuthenticatedSession | null,
    handle: string,
    key: string,
  ): Promise<ApiWorkspace> {
    const runtime = getWebRuntime()
    const db = await runtime.getDb()
    if (runtime.config.mode === 'local') {
      const workspace = await db.workspaces.getWorkspaceById(key, {
        organizationId: 'local',
        userId: null,
      })
      return workspaceDTO.toDTO(workspace)
    }

    const found = await db.workspaces.getWorkspaceByHandle(handle, key)
    if (!found) {
      if (!session) throw new DifflabWebAuthError('Authentication required', 401)
      throw new WorkspaceNotFoundError(key)
    }
    if (found.workspace.visibility === 'public') {
      return workspaceDTO.toDTO(found.workspace)
    }
    if (!session) {
      throw new DifflabWebAuthError('Authentication required', 401)
    }
    if (session.userId) {
      const role = await db.organizations.getMemberRole(found.organization.id, session.userId)
      if (!role) throw new WorkspaceNotFoundError(key)
      return workspaceDTO.toDTO(found.workspace)
    }
    if (
      session.via === 'bearer' &&
      session.organizationId !== found.organization.id &&
      session.organizationId !== found.organization.slug
    ) {
      throw new WorkspaceNotFoundError(key)
    }
    return workspaceDTO.toDTO(found.workspace)
  }

  async transfer(
    session: AuthenticatedSession,
    workspaceKey: string,
    targetOrganizationSlug: string,
  ): Promise<ApiWorkspace> {
    const db = await getWebRuntime().getDb()
    const targetOrg = await db.organizations.getOrganizationBySlug(targetOrganizationSlug)
    if (!targetOrg) throw new OrganizationNotFoundError(targetOrganizationSlug)

    if (targetOrg.kind === 'personal') {
      throw new WorkspaceTransferForbiddenError(
        'Transferring a workspace into a personal account is forbidden',
      )
    }

    if (session.userId) {
      const sourceRole = await db.organizations.getMemberRole(
        session.organizationId,
        session.userId,
      )
      if (sourceRole !== 'owner') {
        throw new WorkspaceTransferForbiddenError(
          'Only owners of the source account can transfer a workspace',
        )
      }
      const targetRole = await db.organizations.getMemberRole(targetOrg.id, session.userId)
      if (targetRole !== 'owner' && targetRole !== 'admin') {
        throw new WorkspaceTransferForbiddenError(
          'Caller must be an owner or admin of the target organization',
        )
      }
    }

    const sourceOrg = await db.organizations.getOrganizationById(session.organizationId)
    if (!sourceOrg) throw new OrganizationNotFoundError(session.organizationId)

    const existingArtifacts = await db.artifacts.listArtifacts({
      organizationId: sourceOrg.id,
      workspaceKey,
    })

    const syncService = new SyncService()
    const relocation = await syncService.prepareWorkspaceObjectTransfer({
      sourceOrg,
      targetOrg,
      workspaceKey,
      artifacts: existingArtifacts,
    })

    let transferred
    try {
      transferred = await db.workspaces.transferWorkspace({
        workspaceKey,
        sourceOrganizationId: session.organizationId,
        targetOrganizationId: targetOrg.id,
      })
    } catch (error) {
      await relocation.cleanupTarget()
      throw error
    }
    await relocation.cleanupSource()
    this.logger
      .withMetadata({
        source_organization: session.organizationId,
        target_organization: targetOrg.id,
        workspace_key: transferred.key,
      })
      .debug('api.workspaces.transferred')
    return workspaceDTO.toDTO(transferred)
  }

  async linkRepository(
    session: AuthenticatedSession,
    workspaceKey: string,
    remoteUrl: string,
  ): Promise<ApiWorkspaceGitRemote> {
    const db = await getWebRuntime().getDb()
    const remote = await db.gitRemotes.linkGitRemoteToWorkspace(
      workspaceKey,
      remoteUrl,
      toActor(session),
    )
    this.logger
      .withMetadata({
        organization: session.organizationId,
        workspace_key: remote.workspaceKey,
        slug: remote.slug,
      })
      .debug('api.workspaces.repository_linked')
    return workspaceGitRemoteDTO.toDTO(remote)
  }
}

// Helpers ---------------------------------------------------------------------
function toActor(session: AuthenticatedSession) {
  return {
    organizationId: session.organizationId,
    userId: session.userId,
  }
}
