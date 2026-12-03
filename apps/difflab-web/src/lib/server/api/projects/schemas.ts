import type { GitRemote, ProjectWithRemotes } from 'difflab-db'
import { z } from 'zod'

// Constants -------------------------------------------------------------------
/** Zod schema for a serialized Git repository link. */
export const repositorySchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  projectKey: z.string(),
  remoteUrl: z.string(),
  slug: z.string(),
  createdAt: z.string(),
})

/** Zod schema for a serialized Difflab project with its linked repositories. */
export const projectSchema = z.object({
  workspaceId: z.string(),
  key: z.string(),
  name: z.string(),
  repositories: z.array(repositorySchema),
  createdAt: z.string(),
  updatedAt: z.string(),
})

/** Zod schema for `POST /api/projects` request bodies. */
export const createProjectRequestSchema = z.object({
  key: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9]{2,15}$/, 'Project key must be 3-16 letters or digits'),
  name: z.string().min(1, 'Project name is required').max(100),
  repositoryUrls: z.array(z.string().min(1)).default([]),
})

/** Zod schema for `POST /api/projects` responses. */
export const createProjectResponseSchema = z.object({
  project: projectSchema,
})

/** Zod schema for `GET /api/projects` responses. */
export const listProjectsResponseSchema = z.object({
  projects: z.array(projectSchema),
})

/** Zod schema for `GET /api/projects/:key` responses. */
export const getProjectResponseSchema = z.object({
  project: projectSchema,
})

/** Zod schema for `POST /api/projects/:key/repositories` request bodies. */
export const linkRepositoryRequestSchema = z.object({
  remoteUrl: z.string().min(1, 'Repository remoteUrl is required'),
})

/** Zod schema for `POST /api/projects/:key/repositories` responses. */
export const linkRepositoryResponseSchema = z.object({
  repository: repositorySchema,
})

// Types -----------------------------------------------------------------------
export type ApiRepository = z.infer<typeof repositorySchema>
export type ApiProject = z.infer<typeof projectSchema>
export type CreateProjectRequest = z.infer<typeof createProjectRequestSchema>
export type LinkRepositoryRequest = z.infer<typeof linkRepositoryRequestSchema>

// API -------------------------------------------------------------------------
/** Serialize a domain `GitRemote` row into the JSON API `Repository` shape. */
export function toApiRepository(remote: GitRemote): ApiRepository {
  return {
    id: remote.id,
    workspaceId: remote.workspaceId,
    projectKey: remote.projectKey,
    remoteUrl: remote.remoteUrl,
    slug: remote.slug,
    createdAt: toIsoString(remote.createdAt),
  }
}

/** Serialize a domain `ProjectWithRemotes` record into the JSON API `Project` shape. */
export function toApiProject(project: ProjectWithRemotes): ApiProject {
  const createdAt = toIsoString(project.createdAt)
  return {
    workspaceId: project.workspaceId,
    key: project.key,
    name: project.name,
    repositories: project.gitRemotes.map(toApiRepository),
    createdAt,
    updatedAt: createdAt,
  }
}

// Helpers ---------------------------------------------------------------------
function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value
}
