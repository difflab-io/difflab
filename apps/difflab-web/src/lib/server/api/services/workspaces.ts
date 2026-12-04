import { createAppLogger, type ILogLayer } from 'utils/logx'
import type { AuthenticatedSession } from '../../auth/index.js'
import { getWebRuntime } from '../../runtime.js'
import {
  workspaceDTO,
  workspaceGitRemoteDTO,
  type ApiWorkspace,
  type ApiWorkspaceGitRemote,
  type CreateWorkspaceRequest,
} from '../dtos/workspaces.js'

// Types -----------------------------------------------------------------------
/** Injectable configuration for `WorkspaceService`. */
export type WorkspaceServiceOptions = {
  logger?: ILogLayer
}

// API -------------------------------------------------------------------------
/** Domain service for organization-scoped workspace and Git remote operations. */
export class WorkspaceService {
  private readonly logger: ILogLayer

  constructor(options: WorkspaceServiceOptions = {}) {
    this.logger = options.logger ?? createAppLogger(['web', 'api', 'workspaces'])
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
    )
    this.logger
      .withMetadata({
        organization: session.organizationId,
        workspace_key: workspace.key,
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
