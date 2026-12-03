import type { AuthenticatedSession } from '../../auth/index.js'
import { getWebRuntime } from '../../runtime.js'
import {
  toApiProject,
  toApiRepository,
  type ApiProject,
  type ApiRepository,
  type CreateProjectRequest,
} from './schemas.js'

// API -------------------------------------------------------------------------
/** Domain service for workspace-scoped project and repository operations. */
export class ProjectApiService {
  async list(session: AuthenticatedSession): Promise<ApiProject[]> {
    const db = await getWebRuntime().getDb()
    const projects = await db.projects.listProjects(toActor(session))
    return projects.map(toApiProject)
  }

  async create(session: AuthenticatedSession, input: CreateProjectRequest): Promise<ApiProject> {
    const db = await getWebRuntime().getDb()
    const project = await db.projects.createProject(
      input.key,
      input.name,
      input.repositoryUrls,
      toActor(session),
    )
    return toApiProject(project)
  }

  async get(session: AuthenticatedSession, key: string): Promise<ApiProject> {
    const db = await getWebRuntime().getDb()
    const project = await db.projects.getProjectById(key, toActor(session))
    return toApiProject(project)
  }

  async linkRepository(
    session: AuthenticatedSession,
    projectKey: string,
    remoteUrl: string,
  ): Promise<ApiRepository> {
    const db = await getWebRuntime().getDb()
    const remote = await db.gitRemotes.linkGitRemoteToProject(
      projectKey,
      remoteUrl,
      toActor(session),
    )
    return toApiRepository(remote)
  }
}

// Helpers ---------------------------------------------------------------------
function toActor(session: AuthenticatedSession) {
  return {
    workspaceId: session.workspaceId,
    userId: session.userId,
  }
}
