import { Hono } from 'hono'
import { describeRoute } from 'hono-openapi'
import { API_VERSION, getWebRuntime, SUPPORTED_API_VERSIONS } from '../../runtime.js'
import { jsonDoc, type ApiEnv } from '../middleware.js'
import { apiErrorResponseSchema, healthResponseSchema } from './schemas.js'

// API -------------------------------------------------------------------------
/** Create the `/api/health` resource router. */
export function createHealthRoutes(): Hono<ApiEnv> {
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

  return router
}
