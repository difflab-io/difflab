import {
  OrganizationConflictError,
  OrganizationNotFoundError,
  TeamConflictError,
  TeamNotFoundError,
  WorkspaceConflictError,
  WorkspaceNotFoundError,
  WorkspaceTransferForbiddenError,
  WorkspaceValidationError,
} from 'difflab-db'
import { StorageKeyValidationError } from 'difflab-storage'
import type { Context, ErrorHandler } from 'hono'
import { annotateWideEvent } from 'utils/logx'
import { ZodError } from 'zod'
import { SandboxLeaseConflictError, SandboxRuntimeError } from 'difflab-sandbox'
import { DifflabWebAuthError } from '../../../../errors.js'
import {
  JobLeaseConflictError,
  SandboxBackendUnavailableError,
  SandboxForbiddenError,
} from '../../sandboxes/runner-service.js'
import { MetricsForbiddenError, MetricsNotFoundError } from '../services/metrics/index.js'
import { WebhookUnauthorizedError } from '../../webhooks/adapter.js'
import type { ApiErrorCode, ApiErrorResponse } from '../dtos/error.js'
import { SyncMissingObjectError, SyncNotImplementedError } from '../services/sync.js'
import type { VersionService } from '../services/version.js'
import type { ApiEnv } from '../types.js'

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

/** Create a Hono error handler that returns standardized JSON envelopes with version headers. */
export function createErrorHandler(versionService: VersionService): ErrorHandler<ApiEnv> {
  return function handleApiError(error: unknown, c: Context<ApiEnv>): Response {
    const response = mapErrorToResponse(error)
    versionService.attachHeaders(response, c.get('apiVersion'))
    return response
  }
}

// Helpers ---------------------------------------------------------------------
function mapErrorToResponse(error: unknown): Response {
  if (error instanceof DifflabWebAuthError) {
    const code: ApiErrorCode =
      error.status === 401
        ? 'unauthenticated'
        : error.status === 403
          ? 'forbidden'
          : 'invalid_argument'
    annotateWideEvent({ error_code: code, status: error.status })
    return errorJson(error.status, code, error.message)
  }
  if (error instanceof SyncNotImplementedError) {
    annotateWideEvent({ error_code: 'not_implemented', status: 501 })
    return errorJson(501, 'not_implemented', error.message)
  }
  if (error instanceof WebhookUnauthorizedError) {
    annotateWideEvent({ error_code: 'unauthenticated', status: 401 })
    return errorJson(401, 'unauthenticated', error.message)
  }
  if (
    error instanceof SyncMissingObjectError ||
    error instanceof JobLeaseConflictError ||
    error instanceof SandboxLeaseConflictError
  ) {
    annotateWideEvent({ error_code: 'already_exists', status: 409 })
    return errorJson(409, 'already_exists', error.message)
  }
  if (
    error instanceof WorkspaceTransferForbiddenError ||
    error instanceof SandboxForbiddenError ||
    error instanceof MetricsForbiddenError
  ) {
    annotateWideEvent({ error_code: 'forbidden', status: 403 })
    return errorJson(403, 'forbidden', error.message)
  }
  if (error instanceof SandboxRuntimeError || error instanceof SandboxBackendUnavailableError) {
    annotateWideEvent({ error_code: 'internal', status: 503 })
    return errorJson(503, 'internal', error.message)
  }
  if (error instanceof ZodError) {
    const message = error.issues.map((issue) => issue.message).join('; ')
    annotateWideEvent({ error_code: 'invalid_argument', status: 400 })
    return errorJson(400, 'invalid_argument', message || 'Invalid request payload')
  }
  if (error instanceof WorkspaceValidationError || error instanceof StorageKeyValidationError) {
    annotateWideEvent({ error_code: 'invalid_argument', status: 400 })
    return errorJson(400, 'invalid_argument', error.message)
  }
  if (
    error instanceof WorkspaceNotFoundError ||
    error instanceof OrganizationNotFoundError ||
    error instanceof TeamNotFoundError ||
    error instanceof MetricsNotFoundError
  ) {
    annotateWideEvent({ error_code: 'not_found', status: 404 })
    return errorJson(404, 'not_found', error.message)
  }
  if (
    error instanceof WorkspaceConflictError ||
    error instanceof OrganizationConflictError ||
    error instanceof TeamConflictError
  ) {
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
