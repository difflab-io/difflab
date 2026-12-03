import { ProjectConflictError, ProjectNotFoundError, ProjectValidationError } from 'difflab-db'
import { Hono, type Context, type Next } from 'hono'
import { describeRoute, openAPIRouteHandler, resolver, validator } from 'hono-openapi'
import { annotateWideEvent } from 'utils/logx'
import { ZodError } from 'zod'
import { DifflabWebAuthError } from '../../../errors.js'
import type { AuthenticatedSession } from '../auth/index.js'
import {
  API_VERSION,
  getWebRuntime,
  RETIRING_API_VERSIONS,
  SUPPORTED_API_VERSIONS,
} from '../runtime.js'
import {
  apiErrorResponseSchema,
  createProjectRequestSchema,
  createProjectResponseSchema,
  getProjectResponseSchema,
  healthResponseSchema,
  linkRepositoryRequestSchema,
  linkRepositoryResponseSchema,
  listProjectsResponseSchema,
  toApiProject,
  toApiRepository,
  type ApiErrorCode,
  type ApiErrorResponse,
} from './schemas.js'

// Constants -------------------------------------------------------------------
const JSON_CONTENT_TYPE = 'application/json'

// Types -----------------------------------------------------------------------
type ApiEnv = {
  Variables: {
    session: AuthenticatedSession | null
    apiVersion: string
  }
}

// API -------------------------------------------------------------------------
/** Create the mounted Hono `/api/*` application with OpenAPI generation, auth, and version middleware. */
export function createApiApp(): Hono<ApiEnv> {
  const app = new Hono<ApiEnv>().basePath('/api')

  app.use('*', versionMiddleware)
  app.use('*', authMiddleware)

  app.onError((error, c) => {
    const response = mapErrorToResponse(error)
    const runtime = getWebRuntime()
    attachVersionHeaders(response, c.get('apiVersion') ?? API_VERSION, runtime.latestClientVersion)
    return response
  })

  app.get(
    '/health',
    describeRoute({
      operationId: 'getHealth',
      summary: 'Check server health, runtime mode, and API/client version metadata',
      responses: {
        200: jsonDoc('Health status', healthResponseSchema),
        426: jsonDoc('Upgrade required', apiErrorResponseSchema),
      },
    }),
    (c) => {
      const runtime = getWebRuntime()
      const session = c.get('session')
      c.header('cache-control', 'no-store')
      return c.json({
        ok: true,
        mode: runtime.config.mode,
        authProvider: runtime.config.authProvider,
        apiVersion: API_VERSION,
        supportedApiVersions: [...SUPPORTED_API_VERSIONS],
        minClientVersion: runtime.minClientVersion,
        latestClientVersion: runtime.latestClientVersion,
        auth: {
          authenticated: session !== null,
          user: session
            ? {
                id: session.userId,
                email: session.email ?? null,
                name: session.name ?? null,
                workspaceId: session.workspaceId,
                via: session.via,
              }
            : null,
        },
      })
    },
  )

  app.get(
    '/projects',
    requireAuth,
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
      const session = c.get('session')!
      const db = await getWebRuntime().getDb()
      const projects = await db.projects.listProjects({
        workspaceId: session.workspaceId,
        userId: session.userId,
      })
      return c.json({ projects: projects.map(toApiProject) })
    },
  )

  app.post(
    '/projects',
    requireAuth,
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
      const session = c.get('session')!
      const body = c.req.valid('json')
      annotateWideEvent({ project_key: body.key })
      const db = await getWebRuntime().getDb()
      const project = await db.projects.createProject(body.key, body.name, body.repositoryUrls, {
        workspaceId: session.workspaceId,
        userId: session.userId,
      })
      return c.json({ project: toApiProject(project) }, 201)
    },
  )

  app.get(
    '/projects/:key',
    requireAuth,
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
      const session = c.get('session')!
      const key = c.req.param('key')
      annotateWideEvent({ project_key: key })
      const db = await getWebRuntime().getDb()
      const project = await db.projects.getProjectById(key, {
        workspaceId: session.workspaceId,
        userId: session.userId,
      })
      return c.json({ project: toApiProject(project) })
    },
  )

  app.post(
    '/projects/:key/repositories',
    requireAuth,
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
      const session = c.get('session')!
      const key = c.req.param('key') ?? ''
      const body = c.req.valid('json')
      annotateWideEvent({ project_key: key })
      const db = await getWebRuntime().getDb()
      const gitRemote = await db.gitRemotes.linkGitRemoteToProject(key, body.remoteUrl, {
        workspaceId: session.workspaceId,
        userId: session.userId,
      })
      return c.json({ repository: toApiRepository(gitRemote) })
    },
  )

  app.get(
    '/openapi',
    openAPIRouteHandler(app, {
      documentation: {
        info: {
          title: 'Difflab API',
          version: API_VERSION,
          description: 'Header-versioned JSON HTTP API served by apps/difflab-web.',
        },
      },
    }),
  )

  return app
}

/** Singleton Hono `/api/*` application mounted inside SvelteKit. */
export const apiApp = createApiApp()

// Helpers ---------------------------------------------------------------------
async function versionMiddleware(c: Context<ApiEnv>, next: Next): Promise<Response | void> {
  const runtime = getWebRuntime()
  let negotiatedApiVersion = API_VERSION

  const requestedApiVersion = c.req.header('x-difflab-api-version')?.trim()
  if (requestedApiVersion) {
    if (!(SUPPORTED_API_VERSIONS as readonly string[]).includes(requestedApiVersion)) {
      return upgradeRequiredResponse(
        `Unsupported API version: ${requestedApiVersion}`,
        runtime.minClientVersion,
        runtime.latestClientVersion,
      )
    }
    negotiatedApiVersion = requestedApiVersion
  }

  const clientVersion = c.req.header('x-difflab-client-version')?.trim()
  if (clientVersion && compareSemver(clientVersion, runtime.minClientVersion) < 0) {
    return upgradeRequiredResponse(
      `Client version ${clientVersion} is below minimum supported ${runtime.minClientVersion}`,
      runtime.minClientVersion,
      runtime.latestClientVersion,
    )
  }

  c.set('apiVersion', negotiatedApiVersion)
  await next()
  attachVersionHeaders(c.res, negotiatedApiVersion, runtime.latestClientVersion)
}

async function authMiddleware(c: Context<ApiEnv>, next: Next): Promise<void> {
  const runtime = getWebRuntime()
  const session = await runtime.authProvider.resolveRequest(c.req.raw)
  c.set('session', session)
  annotateWideEvent({
    authenticated: session !== null,
    workspace: session?.workspaceId ?? null,
  })
  await next()
}

async function requireAuth(c: Context<ApiEnv>, next: Next): Promise<void> {
  if (!c.get('session')) {
    throw new DifflabWebAuthError('Missing or invalid Bearer token', 401)
  }
  await next()
}

function handleValidationFailure(
  result: { success: boolean; error?: ReadonlyArray<{ message: string }> },
  c: Context<ApiEnv>,
) {
  if (result.success) return
  const message =
    result.error?.map((issue) => issue.message).join('; ') || 'Invalid request payload'
  annotateWideEvent({ error_code: 'invalid_argument', status: 400 })
  return c.json<ApiErrorResponse>({ error: { code: 'invalid_argument', message } }, 400)
}

function mapErrorToResponse(error: unknown): Response {
  if (error instanceof DifflabWebAuthError) {
    const code: ApiErrorCode = error.status === 401 ? 'unauthenticated' : 'invalid_argument'
    annotateWideEvent({ error_code: code, status: error.status })
    return errorJson(error.status, code, error.message)
  }
  if (error instanceof ZodError) {
    const message = error.issues.map((issue) => issue.message).join('; ')
    annotateWideEvent({ error_code: 'invalid_argument', status: 400 })
    return errorJson(400, 'invalid_argument', message || 'Invalid request payload')
  }
  if (error instanceof ProjectValidationError) {
    annotateWideEvent({ error_code: 'invalid_argument', status: 400 })
    return errorJson(400, 'invalid_argument', error.message)
  }
  if (error instanceof ProjectNotFoundError) {
    annotateWideEvent({ error_code: 'not_found', status: 404 })
    return errorJson(404, 'not_found', error.message)
  }
  if (error instanceof ProjectConflictError) {
    annotateWideEvent({ error_code: 'already_exists', status: 409 })
    return errorJson(409, 'already_exists', error.message)
  }
  annotateWideEvent({
    error_code: 'internal',
    status: 500,
    error: error instanceof Error ? error.message : String(error),
  })
  return errorJson(500, 'internal', 'Internal server error')
}

function errorJson(
  status: number,
  code: ApiErrorCode,
  message: string,
  extra?: Omit<ApiErrorResponse['error'], 'code' | 'message'>,
): Response {
  const body: ApiErrorResponse = { error: { code, message, ...extra } }
  return Response.json(body, { status })
}

function upgradeRequiredResponse(
  message: string,
  minClientVersion: string,
  latestClientVersion: string,
): Response {
  const response = errorJson(426, 'upgrade_required', message, {
    minClientVersion,
    supportedApiVersions: [...SUPPORTED_API_VERSIONS],
    latestClientVersion,
    upgradeCommand: 'npm install -g @difflab/difflab-cli@latest',
  })
  attachVersionHeaders(response, API_VERSION, latestClientVersion)
  return response
}

function attachVersionHeaders(
  response: Response,
  apiVersion: string,
  latestClientVersion: string,
): void {
  response.headers.set('x-difflab-api-version', apiVersion)
  response.headers.set('x-difflab-latest-client-version', latestClientVersion)
  const retiring = RETIRING_API_VERSIONS[apiVersion]
  if (retiring) {
    response.headers.set('deprecation', retiring.deprecation)
    response.headers.set('sunset', retiring.sunset)
  }
}

function jsonDoc(description: string, schema: Parameters<typeof resolver>[0]) {
  return {
    description,
    content: {
      [JSON_CONTENT_TYPE]: {
        schema: resolver(schema),
      },
    },
  }
}

function compareSemver(a: string, b: string): number {
  const partsA = a
    .replace(/^v/, '')
    .split('-')[0]
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0)
  const partsB = b
    .replace(/^v/, '')
    .split('-')[0]
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0)
  for (let i = 0; i < 3; i += 1) {
    const diff = (partsA[i] ?? 0) - (partsB[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}
