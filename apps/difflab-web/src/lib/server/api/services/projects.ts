import { createAppLogger, type ILogLayer } from 'utils/logx'
import type { AuthenticatedSession } from '../../auth/index.js'
import { getWebRuntime } from '../../runtime.js'
import {
  gitRemoteDTO,
  projectDTO,
  type ApiGitRemote,
  type ApiProject,
  type CreateProjectRequest,
} from '../dtos/projects.js'

// Types -----------------------------------------------------------------------
/** Injectable configuration for `ProjectService`. */
export type ProjectServiceOptions = {
  logger?: ILogLayer
}

// API -------------------------------------------------------------------------
/** Domain service for workspace-scoped project and Git remote operations. */
export class ProjectService {
  private readonly logger: ILogLayer

  constructor(options: ProjectServiceOptions = {}) {
    this.logger = options.logger ?? createAppLogger(['difflab', 'web', 'api', 'projects'])
  }

  async list(session: AuthenticatedSession): Promise<ApiProject[]> {
    const db = await getWebRuntime().getDb()
    const workspaces = await db.workspaces.listWorkspaces(toActor(session))
    this.logger
      .withMetadata({ organization: session.organizationId, count: workspaces.length })
      .debug('api.projects.listed')
    return workspaces.map(projectDTO.toDTO)
  }

  async create(session: AuthenticatedSession, input: CreateProjectRequest): Promise<ApiProject> {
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
      .debug('api.projects.created')
    return projectDTO.toDTO(workspace)
  }

  async get(session: AuthenticatedSession, key: string): Promise<ApiProject> {
    const db = await getWebRuntime().getDb()
    const workspace = await db.workspaces.getWorkspaceById(key, toActor(session))
    this.logger
      .withMetadata({
        organization: session.organizationId,
        workspace_key: workspace.key,
        remotes: workspace.gitRemotes.length,
      })
      .debug('api.projects.fetched')
    return projectDTO.toDTO(workspace)
  }

  async linkRepository(
    session: AuthenticatedSession,
    projectKey: string,
    remoteUrl: string,
  ): Promise<ApiGitRemote> {
    const db = await getWebRuntime().getDb()
    const remote = await db.gitRemotes.linkGitRemoteToWorkspace(
      projectKey,
      remoteUrl,
      toActor(session),
    )
    this.logger
      .withMetadata({
        organization: session.organizationId,
        workspace_key: remote.workspaceKey,
        slug: remote.slug,
      })
      .debug('api.projects.repository_linked')
    return gitRemoteDTO.toDTO(remote)
  }
}

// Helpers ---------------------------------------------------------------------
function toActor(session: AuthenticatedSession) {
  return {
    organizationId: session.organizationId,
    userId: session.userId,
  }
}
