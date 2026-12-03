import { Hono } from 'hono'
import { describeRoute, validator } from 'hono-openapi'
import { annotateWideEvent } from 'utils/logx'
import { apiErrorResponseSchema } from '../health/schemas.js'
import { handleValidationFailure, jsonDoc, requireAuth, type ApiEnv } from '../middleware.js'
import {
  createProjectRequestSchema,
  createProjectResponseSchema,
  getProjectResponseSchema,
  linkRepositoryRequestSchema,
  linkRepositoryResponseSchema,
  listProjectsResponseSchema,
} from './schemas.js'
import { ProjectApiService } from './service.js'

// API -------------------------------------------------------------------------
/** Create the `/api/projects` resource router backed by `ProjectApiService`. */
export function createProjectRoutes(service = new ProjectApiService()): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>()

  router.use('*', requireAuth)

  router.get(
    '/',
    describeRoute({
      operationId: 'listProjects',
      summary: 'List projects and linked Git repositories in the active workspace',
      responses: {
        200: jsonDoc('Workspace projects', listProjectsResponseSchema),
        400: jsonDoc('Invalid workspace or request', apiErrorResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        426: jsonDoc('Upgrade required', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const projects = await service.list(c.get('session')!)
      return c.json({ projects })
    },
  )

  router.post(
    '/',
    describeRoute({
      operationId: 'createProject',
      summary: 'Create a project and optionally link canonical Git repository URLs',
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
      const body = c.req.valid('json')
      annotateWideEvent({ project_key: body.key })
      const project = await service.create(c.get('session')!, body)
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
      const key = c.req.param('key')
      annotateWideEvent({ project_key: key })
      const project = await service.get(c.get('session')!, key)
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
      const key = c.req.param('key') ?? ''
      const body = c.req.valid('json')
      annotateWideEvent({ project_key: key })
      const repository = await service.linkRepository(c.get('session')!, key, body.remoteUrl)
      return c.json({ repository })
    },
  )

  return router
}
