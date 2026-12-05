import { Hono } from 'hono'
import { describeRoute } from 'hono-openapi'
import { getWebRuntime } from '../../runtime.js'
import { apiErrorResponseSchema } from '../dtos/error.js'
import { healthResponseSchema } from '../dtos/health.js'
import { AuthService } from '../services/auth.js'
import { VersionService } from '../services/version.js'
import type { ApiEnv } from '../types.js'
import { jsonDoc } from './docs.js'

// API -------------------------------------------------------------------------
/** Create the `/api/health` route group. */
export function createHealthRoutes(
  authService = new AuthService(),
  versionService = new VersionService(),
): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>()

  router.get(
    '/',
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
      const session = authService.getSession(c)
      const version = versionService.getMetadata()
      c.header('cache-control', 'no-store')
      return c.json({
        ok: true,
        mode: runtime.config.mode,
        authProvider: runtime.config.authProvider,
        apiVersion: version.apiVersion,
        supportedApiVersions: version.supportedApiVersions,
        minClientVersion: version.minClientVersion,
        latestClientVersion: version.latestClientVersion,
        auth: {
          authenticated: session !== null,
          user: session
            ? {
                id: session.userId,
                email: session.email ?? null,
                name: session.name ?? null,
                organizationId: session.organizationId,
                via: session.via,
              }
            : null,
        },
      })
    },
  )

  return router
}
