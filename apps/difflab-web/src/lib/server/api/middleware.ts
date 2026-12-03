import { ProjectConflictError, ProjectNotFoundError, ProjectValidationError } from 'difflab-db'
import type { Context, Next } from 'hono'
import { resolver } from 'hono-openapi'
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
import type { ApiErrorCode, ApiErrorResponse } from './health/schemas.js'

// Constants -------------------------------------------------------------------
const JSON_CONTENT_TYPE = 'application/json'

// Types -----------------------------------------------------------------------
/** Hono environment bindings shared across `/api/*` middleware and resource routers. */
export type ApiEnv = {
  Variables: {
    session: AuthenticatedSession | null
    apiVersion: string
  }
}

// API -------------------------------------------------------------------------
/** Validate `x-difflab-api-version` and `x-difflab-client-version`, attaching response version headers. */
export async function versionMiddleware(c: Context<ApiEnv>, next: Next): Promise<Response | void> {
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

/** Resolve the caller session through the configured `AuthProvider` and annotate wide events. */
export async function authMiddleware(c: Context<ApiEnv>, next: Next): Promise<void> {
  const runtime = getWebRuntime()
  const session = await runtime.authProvider.resolveRequest(c.req.raw)
  c.set('session', session)
  annotateWideEvent({
    authenticated: session !== null,
    workspace: session?.workspaceId ?? null,
  })
  await next()
}

/** Enforce an authenticated session on protected `/api/*` endpoints. */
export async function requireAuth(c: Context<ApiEnv>, next: Next): Promise<void> {
  if (!c.get('session')) {
    throw new DifflabWebAuthError('Missing or invalid Bearer token', 401)
  }
  await next()
}

/** Handle `hono-openapi` Zod validation failures with a standardized `400` error envelope. */
export function handleValidationFailure(
  result: { success: boolean; error?: ReadonlyArray<{ message: string }> },
  c: Context<ApiEnv>,
) {
  if (result.success) return
  const message =
    result.error?.map((issue) => issue.message).join('; ') || 'Invalid request payload'
  annotateWideEvent({ error_code: 'invalid_argument', status: 400 })
  return c.json<ApiErrorResponse>({ error: { code: 'invalid_argument', message } }, 400)
}

/** Handle uncaught route and middleware errors with standardized JSON envelopes and version headers. */
export function handleApiError(error: unknown, c: Context<ApiEnv>): Response {
  const response = mapErrorToResponse(error)
  const runtime = getWebRuntime()
  attachVersionHeaders(response, c.get('apiVersion') ?? API_VERSION, runtime.latestClientVersion)
  return response
}

/** Build an OpenAPI JSON response descriptor from a Zod schema. */
export function jsonDoc(description: string, schema: Parameters<typeof resolver>[0]) {
  return {
    description,
    content: {
      [JSON_CONTENT_TYPE]: {
        schema: resolver(schema),
      },
    },
  }
}

// Helpers ---------------------------------------------------------------------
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
