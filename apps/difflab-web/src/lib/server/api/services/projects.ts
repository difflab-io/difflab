import type { AuthenticatedSession } from '../../auth/index.js'
import { getWebRuntime } from '../../runtime.js'
import {
  gitRemoteDTO,
  projectDTO,
  type ApiGitRemote,
  type ApiProject,
  type CreateProjectRequest,
} from '../dtos/projects.js'

// API -------------------------------------------------------------------------
/** Domain service for workspace-scoped project and Git remote operations. */
export class ProjectService {
  async list(session: AuthenticatedSession): Promise<ApiProject[]> {
    const db = await getWebRuntime().getDb()
    const projects = await db.projects.listProjects(toActor(session))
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
    return projectDTO.toDTO(project)
  }

  async get(session: AuthenticatedSession, key: string): Promise<ApiProject> {
    const db = await getWebRuntime().getDb()
    const project = await db.projects.getProjectById(key, toActor(session))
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
