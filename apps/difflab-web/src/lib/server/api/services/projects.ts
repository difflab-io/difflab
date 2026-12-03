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
    this.logger = options.logger ?? createAppLogger(['web', 'api', 'projects'])
  }

  async list(session: AuthenticatedSession): Promise<ApiProject[]> {
    const db = await getWebRuntime().getDb()
    const projects = await db.projects.listProjects(toActor(session))
    this.logger
      .withMetadata({ workspace: session.workspaceId, count: projects.length })
      .debug('api.projects.listed')
    return projects.map(projectDTO.toDTO)
  }

  async create(session: AuthenticatedSession, input: CreateProjectRequest): Promise<ApiProject> {
    const db = await getWebRuntime().getDb()
    const project = await db.projects.createProject(
      input.key,
      input.name,
      input.repositoryUrls,
      toActor(session),
    )
    this.logger
      .withMetadata({
        workspace: session.workspaceId,
        project_key: project.key,
        remotes: project.gitRemotes.length,
      })
      .debug('api.projects.created')
    return projectDTO.toDTO(project)
  }

  async get(session: AuthenticatedSession, key: string): Promise<ApiProject> {
    const db = await getWebRuntime().getDb()
    const project = await db.projects.getProjectById(key, toActor(session))
    this.logger
      .withMetadata({
        workspace: session.workspaceId,
        project_key: project.key,
        remotes: project.gitRemotes.length,
      })
      .debug('api.projects.fetched')
    return projectDTO.toDTO(project)
  }

  async linkRepository(
    session: AuthenticatedSession,
    projectKey: string,
    remoteUrl: string,
  ): Promise<ApiGitRemote> {
    const db = await getWebRuntime().getDb()
    const remote = await db.gitRemotes.linkGitRemoteToProject(
      projectKey,
      remoteUrl,
      toActor(session),
    )
    this.logger
      .withMetadata({
        workspace: session.workspaceId,
        project_key: remote.projectKey,
        slug: remote.slug,
      })
      .debug('api.projects.repository_linked')
    return gitRemoteDTO.toDTO(remote)
  }
}

// Helpers ---------------------------------------------------------------------
function toActor(session: AuthenticatedSession) {
  return {
    workspaceId: session.workspaceId,
    userId: session.userId,
  }
}
