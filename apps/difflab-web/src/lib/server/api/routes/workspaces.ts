import { Hono } from 'hono'
import { describeRoute, validator } from 'hono-openapi'
import { annotateWideEvent } from 'utils/logx'
import { apiErrorResponseSchema } from '../dtos/error.js'
import {
  createWorkspaceRequestSchema,
  createWorkspaceResponseSchema,
  getWorkspaceResponseSchema,
  linkWorkspaceRepositoryRequestSchema,
  linkWorkspaceRepositoryResponseSchema,
  listWorkspacesResponseSchema,
} from '../dtos/workspaces.js'
import { createRequireAuthMiddleware, handleValidationFailure } from '../middleware/index.js'
import { AuthService } from '../services/auth.js'
import { WorkspaceService } from '../services/workspaces.js'
import type { ApiEnv } from '../types.js'
import { jsonDoc } from './docs.js'

// API -------------------------------------------------------------------------
/** Create the `/api/workspaces` route group backed by `WorkspaceService` and `AuthService`. */
export function createWorkspaceRoutes(
  workspaceService = new WorkspaceService(),
  authService = new AuthService(),
): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>()

  router.use('*', createRequireAuthMiddleware(authService))

  router.get(
    '/',
    describeRoute({
      operationId: 'listWorkspaces',
      summary: 'List workspaces and linked Git remotes in the active organization',
      responses: {
        200: jsonDoc('Organization workspaces', listWorkspacesResponseSchema),
        400: jsonDoc('Invalid organization or request', apiErrorResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        426: jsonDoc('Upgrade required', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const session = authService.requireSession(c)
      const workspaces = await workspaceService.list(session)
      return c.json({ workspaces })
    },
  )

  router.post(
    '/',
    describeRoute({
      operationId: 'createWorkspace',
      summary: 'Create a workspace and optionally link canonical Git remote URLs',
      responses: {
        201: jsonDoc('Created workspace', createWorkspaceResponseSchema),
        400: jsonDoc('Validation error', apiErrorResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        409: jsonDoc('Workspace or repository conflict', apiErrorResponseSchema),
        426: jsonDoc('Upgrade required', apiErrorResponseSchema),
      },
    }),
    validator('json', createWorkspaceRequestSchema, handleValidationFailure),
    async (c) => {
      const session = authService.requireSession(c)
      const body = c.req.valid('json')
      annotateWideEvent({ workspace_key: body.key })
      const workspace = await workspaceService.create(session, body)
      return c.json({ workspace }, 201)
    },
  )

  router.get(
    '/:key',
    describeRoute({
      operationId: 'getWorkspace',
      summary: 'Fetch a single workspace by key in the active organization',
      responses: {
        200: jsonDoc('Workspace details', getWorkspaceResponseSchema),
        400: jsonDoc('Invalid workspace key or organization', apiErrorResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        404: jsonDoc('Workspace not found', apiErrorResponseSchema),
        426: jsonDoc('Upgrade required', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const session = authService.requireSession(c)
      const key = c.req.param('key')
      annotateWideEvent({ workspace_key: key })
      const workspace = await workspaceService.get(session, key)
      return c.json({ workspace })
    },
  )

  router.post(
    '/:key/repositories',
    describeRoute({
      operationId: 'linkWorkspaceRepository',
      summary: 'Link a canonical Git remote URL to an existing workspace',
      responses: {
        200: jsonDoc('Linked repository', linkWorkspaceRepositoryResponseSchema),
        400: jsonDoc('Validation error', apiErrorResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        404: jsonDoc('Workspace not found', apiErrorResponseSchema),
        409: jsonDoc('Repository already linked to another workspace', apiErrorResponseSchema),
        426: jsonDoc('Upgrade required', apiErrorResponseSchema),
      },
    }),
    validator('json', linkWorkspaceRepositoryRequestSchema, handleValidationFailure),
    async (c) => {
      const session = authService.requireSession(c)
      const key = c.req.param('key') ?? ''
      const body = c.req.valid('json')
      annotateWideEvent({ workspace_key: key })
      const repository = await workspaceService.linkRepository(session, key, body.remoteUrl)
      return c.json({ repository })
    },
  )

  return router
}
