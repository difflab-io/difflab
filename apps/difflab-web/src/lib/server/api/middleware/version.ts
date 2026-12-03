import type { Context, MiddlewareHandler, Next } from 'hono'
import { annotateWideEvent } from 'utils/logx'
import type { VersionService } from '../services/version.js'
import type { ApiEnv } from '../types.js'

// API -------------------------------------------------------------------------
/** Create middleware that delegates API/client version negotiation and headers to `VersionService`. */
export function createVersionMiddleware(versionService: VersionService): MiddlewareHandler<ApiEnv> {
  return async function versionMiddleware(
    c: Context<ApiEnv>,
    next: Next,
  ): Promise<Response | void> {
    const result = versionService.negotiate({
      apiVersion: c.req.header('x-difflab-api-version'),
      clientVersion: c.req.header('x-difflab-client-version'),
    })
    if (!result.ok) {
      annotateWideEvent({ error_code: 'upgrade_required', status: result.status })
      const response = Response.json(result.body, { status: result.status })
      versionService.attachHeaders(response, result.apiVersion)
      return response
    }

    c.set('apiVersion', result.apiVersion)
    await next()
    versionService.attachHeaders(c.res, result.apiVersion)
  }
}
