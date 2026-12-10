import { createHash } from 'node:crypto'
import { Hono } from 'hono'
import { describeRoute, validator } from 'hono-openapi'
import { annotateWideEvent } from 'utils/logx'
import { apiErrorResponseSchema } from '../dtos/error.js'
import {
  artifactKindSchema,
  getArtifactResponseSchema,
  listArtifactsResponseSchema,
} from '../dtos/artifacts.js'
import {
  syncCommitRequestSchema,
  syncCommitResponseSchema,
  syncPlanRequestSchema,
  syncPlanResponseSchema,
} from '../dtos/sync.js'
import {
  createWorkspaceRequestSchema,
  createWorkspaceResponseSchema,
  getWorkspaceResponseSchema,
  linkWorkspaceRepositoryRequestSchema,
  linkWorkspaceRepositoryResponseSchema,
  listWorkspacesResponseSchema,
  transferWorkspaceRequestSchema,
  transferWorkspaceResponseSchema,
  updateWorkspaceRequestSchema,
  updateWorkspaceResponseSchema,
} from '../dtos/workspaces.js'
import { createRequireAuthMiddleware, handleValidationFailure } from '../middleware/index.js'
import { ArtifactService } from '../services/artifacts.js'
import { AuthService } from '../services/auth.js'
import { SyncService } from '../services/sync.js'
import { WorkspaceService } from '../services/workspaces.js'
import type { ApiEnv } from '../types.js'
import { jsonDoc } from './docs.js'

// API -------------------------------------------------------------------------
/** Create the `/api/workspaces` route group backed by `WorkspaceService` and `AuthService`. */
export function createWorkspaceRoutes(
  workspaceService = new WorkspaceService(),
  authService = new AuthService(),
  artifactService = new ArtifactService(),
  syncService = new SyncService(),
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

  router.patch(
    '/:key',
    describeRoute({
      operationId: 'updateWorkspace',
      summary: 'Update workspace display name or public/private visibility',
      responses: {
        200: jsonDoc('Updated workspace', updateWorkspaceResponseSchema),
        400: jsonDoc('Validation error', apiErrorResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Workspace not found', apiErrorResponseSchema),
        426: jsonDoc('Upgrade required', apiErrorResponseSchema),
      },
    }),
    validator('json', updateWorkspaceRequestSchema, handleValidationFailure),
    async (c) => {
      const session = authService.requireSession(c)
      const key = c.req.param('key') ?? ''
      const body = c.req.valid('json')
      annotateWideEvent({ workspace_key: key })
      const workspace = await workspaceService.update(session, key, body)
      return c.json({ workspace })
    },
  )

  router.post(
    '/:key/transfer',
    describeRoute({
      operationId: 'transferWorkspace',
      summary: 'Transfer a workspace from a personal account or org into a target organization',
      responses: {
        200: jsonDoc('Transferred workspace', transferWorkspaceResponseSchema),
        400: jsonDoc('Validation error', apiErrorResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden role or org-to-personal transfer blocked', apiErrorResponseSchema),
        404: jsonDoc('Workspace or target organization not found', apiErrorResponseSchema),
        409: jsonDoc(
          'Target organization workspace key or Git remote conflict',
          apiErrorResponseSchema,
        ),
        426: jsonDoc('Upgrade required', apiErrorResponseSchema),
      },
    }),
    validator('json', transferWorkspaceRequestSchema, handleValidationFailure),
    async (c) => {
      const session = authService.requireSession(c)
      const key = c.req.param('key') ?? ''
      const body = c.req.valid('json')
      annotateWideEvent({
        workspace_key: key,
        target_organization: body.targetOrganizationSlug,
      })
      const workspace = await workspaceService.transfer(session, key, body.targetOrganizationSlug)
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

  router.get(
    '/:key/artifacts',
    describeRoute({
      operationId: 'listWorkspaceArtifacts',
      summary: 'List synced or local artifacts in a workspace with optional filters',
      responses: {
        200: jsonDoc('Workspace artifacts', listArtifactsResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        404: jsonDoc('Workspace not found', apiErrorResponseSchema),
        426: jsonDoc('Upgrade required', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const session = authService.requireSession(c)
      const key = c.req.param('key') ?? ''
      const rawKind = c.req.query('kind')
      const parsedKind = rawKind ? artifactKindSchema.safeParse(rawKind) : null
      if (parsedKind && !parsedKind.success) {
        return c.json(
          { error: { code: 'invalid_argument', message: 'Invalid artifact kind' } },
          400,
        )
      }
      const artifacts = await artifactService.list(session, key, {
        kind: parsedKind?.success ? parsedKind.data : undefined,
        repoSlug: c.req.query('repoSlug') || undefined,
        createdByUserId: c.req.query('createdByUserId') || undefined,
        status: c.req.query('status') || undefined,
        query: c.req.query('q') || undefined,
      })
      return c.json({ artifacts })
    },
  )

  router.get(
    '/:key/artifacts/:kind/:repoSlug/:slug',
    describeRoute({
      operationId: 'getWorkspaceArtifact',
      summary: 'Fetch full file contents for one workspace artifact',
      responses: {
        200: jsonDoc('Artifact detail', getArtifactResponseSchema),
        400: jsonDoc('Invalid artifact parameters', apiErrorResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        404: jsonDoc('Artifact or workspace not found', apiErrorResponseSchema),
        426: jsonDoc('Upgrade required', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const session = authService.requireSession(c)
      const key = c.req.param('key') ?? ''
      const parsedKind = artifactKindSchema.safeParse(c.req.param('kind'))
      if (!parsedKind.success) {
        return c.json(
          { error: { code: 'invalid_argument', message: 'Invalid artifact kind' } },
          400,
        )
      }
      const artifact = await artifactService.getDetail(session, {
        workspaceKey: key,
        kind: parsedKind.data,
        repoSlug: c.req.param('repoSlug') ?? '',
        slug: c.req.param('slug') ?? '',
        createdByUserId: c.req.query('createdByUserId') || undefined,
      })
      const etag = `"${createHash('sha256')
        .update(JSON.stringify(artifact.files.map((f) => `${f.relativePath}:${f.content}`)))
        .update(`:${artifact.status ?? ''}`)
        .digest('hex')}"`
      c.header('ETag', etag)
      if (c.req.header('if-none-match') === etag) {
        return c.body(null, 304)
      }
      return c.json({ artifact })
    },
  )

  router.post(
    '/:key/sync/plan',
    describeRoute({
      operationId: 'planWorkspaceSync',
      summary: 'Compute two-way sync plan and issue short-lived presigned S3/GCS URLs',
      responses: {
        200: jsonDoc('Sync plan with presigned URLs', syncPlanResponseSchema),
        400: jsonDoc('Validation error', apiErrorResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        404: jsonDoc('Workspace not found', apiErrorResponseSchema),
        501: jsonDoc('Remote sync disabled in local mode', apiErrorResponseSchema),
        426: jsonDoc('Upgrade required', apiErrorResponseSchema),
      },
    }),
    validator('json', syncPlanRequestSchema, handleValidationFailure),
    async (c) => {
      const session = authService.requireSession(c)
      const key = c.req.param('key') ?? ''
      const body = c.req.valid('json')
      annotateWideEvent({ workspace_key: key, repo_slug: body.repoSlug })
      const plan = await syncService.plan(session, key, body)
      return c.json(plan)
    },
  )

  router.post(
    '/:key/sync/commit',
    describeRoute({
      operationId: 'commitWorkspaceSync',
      summary: 'Verify uploaded presigned objects and commit artifact metadata rows',
      responses: {
        200: jsonDoc('Committed artifacts', syncCommitResponseSchema),
        400: jsonDoc('Validation error', apiErrorResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        404: jsonDoc('Workspace not found', apiErrorResponseSchema),
        409: jsonDoc('Referenced object missing in storage', apiErrorResponseSchema),
        501: jsonDoc('Remote sync disabled in local mode', apiErrorResponseSchema),
        426: jsonDoc('Upgrade required', apiErrorResponseSchema),
      },
    }),
    validator('json', syncCommitRequestSchema, handleValidationFailure),
    async (c) => {
      const session = authService.requireSession(c)
      const key = c.req.param('key') ?? ''
      const body = c.req.valid('json')
      annotateWideEvent({ workspace_key: key, repo_slug: body.repoSlug })
      const result = await syncService.commit(session, key, body)
      return c.json(result)
    },
  )

  return router
}
