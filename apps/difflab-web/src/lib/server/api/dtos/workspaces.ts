import type { GitRemote, WorkspaceWithRemotes } from 'difflab-db'
import { defineDTO } from 'utils/dto'
import { z } from 'zod'

// Constants -------------------------------------------------------------------
/** Zod schema for a serialized Git remote link inside a workspace. */
export const workspaceGitRemoteSchema = z.object({
  id: z.string(),
  organizationId: z.string(),
  workspaceKey: z.string(),
  remoteUrl: z.string(),
  slug: z.string(),
  createdAt: z.string(),
})

/** Zod schema for a serialized Difflab workspace with its linked Git remotes. */
export const workspaceSchema = z.object({
  organizationId: z.string(),
  key: z.string(),
  name: z.string(),
  gitRemotes: z.array(workspaceGitRemoteSchema),
  createdAt: z.string(),
  updatedAt: z.string(),
})

/** Zod schema for `POST /api/workspaces` request bodies. */
export const createWorkspaceRequestSchema = z.object({
  key: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9]{2,15}$/, 'Workspace key must be 3-16 letters or digits'),
  name: z.string().min(1, 'Workspace name is required').max(100),
  repositoryUrls: z.array(z.string().min(1)).default([]),
})

/** Zod schema for `POST /api/workspaces` responses. */
export const createWorkspaceResponseSchema = z.object({
  workspace: workspaceSchema,
})

/** Zod schema for `GET /api/workspaces` responses. */
export const listWorkspacesResponseSchema = z.object({
  workspaces: z.array(workspaceSchema),
})

/** Zod schema for `GET /api/workspaces/:key` responses. */
export const getWorkspaceResponseSchema = z.object({
  workspace: workspaceSchema,
})

/** Zod schema for `POST /api/workspaces/:key/repositories` request bodies. */
export const linkWorkspaceRepositoryRequestSchema = z.object({
  remoteUrl: z.string().min(1, 'Repository remoteUrl is required'),
})

/** Zod schema for `POST /api/workspaces/:key/repositories` responses. */
export const linkWorkspaceRepositoryResponseSchema = z.object({
  repository: workspaceGitRemoteSchema,
})

// Types -----------------------------------------------------------------------
export type ApiWorkspaceGitRemote = z.infer<typeof workspaceGitRemoteSchema>
export type ApiWorkspace = z.infer<typeof workspaceSchema>
export type CreateWorkspaceRequest = z.infer<typeof createWorkspaceRequestSchema>
export type LinkWorkspaceRepositoryRequest = z.infer<typeof linkWorkspaceRepositoryRequestSchema>

// API -------------------------------------------------------------------------
/** Contract mapper between domain `GitRemote` rows and JSON API `ApiWorkspaceGitRemote` payloads. */
export const workspaceGitRemoteDTO = defineDTO<GitRemote, typeof workspaceGitRemoteSchema>({
  schema: workspaceGitRemoteSchema,
  toDTO(remote) {
    return {
      id: remote.id,
      organizationId: remote.organizationId,
      workspaceKey: remote.workspaceKey,
      remoteUrl: remote.remoteUrl,
      slug: remote.slug,
      createdAt: toIsoString(remote.createdAt),
    }
  },
})

/** Contract mapper between domain `WorkspaceWithRemotes` records and JSON API `ApiWorkspace` payloads. */
export const workspaceDTO = defineDTO<WorkspaceWithRemotes, typeof workspaceSchema>({
  schema: workspaceSchema,
  toDTO(workspace) {
    const createdAt = toIsoString(workspace.createdAt)
    return {
      organizationId: workspace.organizationId,
      key: workspace.key,
      name: workspace.name,
      gitRemotes: workspace.gitRemotes.map(workspaceGitRemoteDTO.toDTO),
      createdAt,
      updatedAt: createdAt,
    }
  },
})

// Helpers ---------------------------------------------------------------------
function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value
}
