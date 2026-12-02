import { ProjectConflictError, ProjectNotFoundError, ProjectValidationError } from 'difflab-db'
import { annotateWideEvent } from 'utils/logx'
import { ZodError } from 'zod'
import { DifflabWebAuthError } from '../../../errors.js'
import type { AuthenticatedSession } from '../auth/index.js'
import type { ApiErrorCode, ApiErrorResponse } from './schemas.js'

// Types -----------------------------------------------------------------------
/** Optional extra fields attached to an `ApiErrorResponse` (such as `426` upgrade metadata). */
export type ApiErrorExtra = Omit<ApiErrorResponse['error'], 'code' | 'message'>

// API -------------------------------------------------------------------------
/** Build a standardized JSON error `Response` for `/api/*` endpoints. */
export function apiErrorResponse(
  status: number,
  code: ApiErrorCode,
  message: string,
  extra?: ApiErrorExtra,
  headers?: HeadersInit,
): Response {
  const body: ApiErrorResponse = {
    error: {
      code,
      message,
      ...extra,
    },
  }
  return Response.json(body, { status, headers })
}

/** Require an authenticated session on `/api/*` routes, throwing `401` when missing. */
export function requireApiSession(locals: App.Locals): AuthenticatedSession {
  if (!locals.session) {
    throw new DifflabWebAuthError('Missing or invalid Bearer token', 401)
  }
  return locals.session
}

/** Parse a JSON request body and validate it against a Zod schema. */
export async function parseJsonBody<T>(
  request: Request,
  schema: { parse: (input: unknown) => T },
): Promise<T> {
  let raw: unknown
  try {
    raw = await request.json()
  } catch {
    throw new ProjectValidationError('Request body must be valid JSON')
  }
  return schema.parse(raw)
}

/** Convert domain, auth, or Zod validation errors into standardized `/api/*` error responses. */
export function handleApiError(error: unknown): Response {
  if (error instanceof DifflabWebAuthError) {
    const code: ApiErrorCode = error.status === 401 ? 'unauthenticated' : 'invalid_argument'
    annotateWideEvent({ error_code: code, status: error.status })
    return apiErrorResponse(error.status, code, error.message)
  }
  if (error instanceof ZodError) {
    const message = error.issues.map((issue) => issue.message).join('; ')
    annotateWideEvent({ error_code: 'invalid_argument', status: 400 })
    return apiErrorResponse(400, 'invalid_argument', message || 'Invalid request payload')
  }
  if (error instanceof ProjectValidationError) {
    annotateWideEvent({ error_code: 'invalid_argument', status: 400 })
    return apiErrorResponse(400, 'invalid_argument', error.message)
  }
  if (error instanceof ProjectNotFoundError) {
    annotateWideEvent({ error_code: 'not_found', status: 404 })
    return apiErrorResponse(404, 'not_found', error.message)
  }
  if (error instanceof ProjectConflictError) {
    annotateWideEvent({ error_code: 'already_exists', status: 409 })
    return apiErrorResponse(409, 'already_exists', error.message)
  }
  annotateWideEvent({
    error_code: 'internal',
    status: 500,
    error: error instanceof Error ? error.message : String(error),
  })
  return apiErrorResponse(500, 'internal', 'Internal server error')
}
