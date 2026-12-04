import type { GitRemote, WorkspaceWithRemotes } from 'difflab-db'
import { defineDTO } from 'utils/dto'
import { z } from 'zod'

// Constants -------------------------------------------------------------------
/** Zod schema for a serialized Git remote link. */
export const gitRemoteSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  projectKey: z.string(),
  remoteUrl: z.string(),
  slug: z.string(),
  createdAt: z.string(),
})

/** Zod schema for a serialized Difflab project with its linked Git remotes. */
export const projectSchema = z.object({
  workspaceId: z.string(),
  key: z.string(),
  name: z.string(),
  gitRemotes: z.array(gitRemoteSchema),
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
  repository: gitRemoteSchema,
})

// Types -----------------------------------------------------------------------
export type ApiGitRemote = z.infer<typeof gitRemoteSchema>
export type ApiProject = z.infer<typeof projectSchema>
export type CreateProjectRequest = z.infer<typeof createProjectRequestSchema>
export type LinkRepositoryRequest = z.infer<typeof linkRepositoryRequestSchema>

// API -------------------------------------------------------------------------
/** Contract mapper between domain `GitRemote` rows and JSON API `ApiGitRemote` payloads. */
export const gitRemoteDTO = defineDTO<GitRemote, typeof gitRemoteSchema>({
  schema: gitRemoteSchema,
  toDTO(remote) {
    return {
      id: remote.id,
      workspaceId: remote.organizationId,
      projectKey: remote.workspaceKey,
      remoteUrl: remote.remoteUrl,
      slug: remote.slug,
      createdAt: toIsoString(remote.createdAt),
    }
  },
})

/** @deprecated Contract mapper for legacy `/api/projects*` payloads (removed in DIFF-333). */
export const projectDTO = defineDTO<WorkspaceWithRemotes, typeof projectSchema>({
  schema: projectSchema,
  toDTO(workspace) {
    const createdAt = toIsoString(workspace.createdAt)
    return {
      workspaceId: workspace.organizationId,
      key: workspace.key,
      name: workspace.name,
      gitRemotes: workspace.gitRemotes.map(gitRemoteDTO.toDTO),
      createdAt,
      updatedAt: createdAt,
    }
  },
})

// Helpers ---------------------------------------------------------------------
function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value
}
