import { Hono } from 'hono'
import { describeRoute, validator } from 'hono-openapi'
import { annotateWideEvent } from 'utils/logx'
import { apiErrorResponseSchema } from '../dtos/error.js'
import {
  createProjectRequestSchema,
  createProjectResponseSchema,
  getProjectResponseSchema,
  linkRepositoryRequestSchema,
  linkRepositoryResponseSchema,
  listProjectsResponseSchema,
} from '../dtos/projects.js'
import { createRequireAuthMiddleware, handleValidationFailure } from '../middleware/index.js'
import { AuthService } from '../services/auth.js'
import { ProjectService } from '../services/projects.js'
import type { ApiEnv } from '../types.js'
import { jsonDoc } from './docs.js'

// API -------------------------------------------------------------------------
/** Create the `/api/projects` route group backed by `ProjectService` and `AuthService`. */
export function createProjectRoutes(
  projectService = new ProjectService(),
  authService = new AuthService(),
): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>()

  router.use('*', createRequireAuthMiddleware(authService))
  router.use('*', async (c, next) => {
    await next()
    c.res.headers.set('deprecation', 'true')
  })

  router.get(
    '/',
    describeRoute({
      operationId: 'listProjects',
      summary: 'List projects and linked Git remotes in the active workspace',
      responses: {
        200: jsonDoc('Workspace projects', listProjectsResponseSchema),
        400: jsonDoc('Invalid workspace or request', apiErrorResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        426: jsonDoc('Upgrade required', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const session = authService.requireSession(c)
      const projects = await projectService.list(session)
      return c.json({ projects })
    },
  )

  router.post(
    '/',
    describeRoute({
      operationId: 'createProject',
      summary: 'Create a project and optionally link canonical Git remote URLs',
      responses: {
        201: jsonDoc('Created project', createProjectResponseSchema),
        400: jsonDoc('Validation error', apiErrorResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        409: jsonDoc('Project or repository conflict', apiErrorResponseSchema),
        426: jsonDoc('Upgrade required', apiErrorResponseSchema),
      },
    }),
    validator('json', createProjectRequestSchema, handleValidationFailure),
    async (c) => {
      const session = authService.requireSession(c)
      const body = c.req.valid('json')
      annotateWideEvent({ project_key: body.key })
      const project = await projectService.create(session, body)
      return c.json({ project }, 201)
    },
  )

  router.get(
    '/:key',
    describeRoute({
      operationId: 'getProject',
      summary: 'Fetch a single project by key in the active workspace',
      responses: {
        200: jsonDoc('Project details', getProjectResponseSchema),
        400: jsonDoc('Invalid project key or workspace', apiErrorResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        404: jsonDoc('Project not found', apiErrorResponseSchema),
        426: jsonDoc('Upgrade required', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const session = authService.requireSession(c)
      const key = c.req.param('key')
      annotateWideEvent({ project_key: key })
      const project = await projectService.get(session, key)
      return c.json({ project })
    },
  )

  router.post(
    '/:key/repositories',
    describeRoute({
      operationId: 'linkRepository',
      summary: 'Link a canonical Git remote URL to an existing project',
      responses: {
        200: jsonDoc('Linked repository', linkRepositoryResponseSchema),
        400: jsonDoc('Validation error', apiErrorResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        404: jsonDoc('Project not found', apiErrorResponseSchema),
        409: jsonDoc('Repository already linked to another project', apiErrorResponseSchema),
        426: jsonDoc('Upgrade required', apiErrorResponseSchema),
      },
    }),
    validator('json', linkRepositoryRequestSchema, handleValidationFailure),
    async (c) => {
      const session = authService.requireSession(c)
      const key = c.req.param('key') ?? ''
      const body = c.req.valid('json')
      annotateWideEvent({ project_key: key })
      const repository = await projectService.linkRepository(session, key, body.remoteUrl)
      return c.json({ repository })
    },
  )

  return router
}
