import { ProjectConflictError, ProjectNotFoundError, ProjectValidationError } from 'difflab-db'
import type { Context } from 'hono'
import { annotateWideEvent } from 'utils/logx'
import { ZodError } from 'zod'
import { DifflabWebAuthError } from '../../../../errors.js'
import { API_VERSION, getWebRuntime } from '../../runtime.js'
import type { ApiErrorCode, ApiErrorResponse } from '../dtos/error.js'
import type { ApiEnv } from '../types.js'
import { attachVersionHeaders } from './version.js'

// API -------------------------------------------------------------------------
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

function errorJson(status: number, code: ApiErrorCode, message: string): Response {
  const body: ApiErrorResponse = { error: { code, message } }
  return Response.json(body, { status })
}
