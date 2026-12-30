import { Hono } from 'hono'
import { describeRoute } from 'hono-openapi'
import { getWebRuntime, webLogger } from '../../runtime.js'
import { apiErrorResponseSchema } from '../dtos/error.js'
import {
  healthResponseSchema,
  livenessResponseSchema,
  readinessResponseSchema,
} from '../dtos/health.js'
import { AuthService } from '../services/auth.js'
import { VersionService } from '../services/version.js'
import type { ApiEnv } from '../types.js'
import { jsonDoc } from './docs.js'

// Constants -------------------------------------------------------------------
const CREDENTIAL_URL_PATTERN = /([a-z][a-z0-9+.-]*:\/\/)([^@\s/]+)@/gi

// API -------------------------------------------------------------------------
/** Create unauthenticated Kubernetes probe routes (`/api/healthz` and `/api/readyz`). */
export function createProbeRoutes(): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>()

  router.get(
    '/healthz',
    describeRoute({
      operationId: 'getHealthz',
      summary: 'Kubernetes liveness probe confirming the web server process is alive',
      responses: {
        200: jsonDoc('Server process is alive', livenessResponseSchema),
      },
    }),
    (c) => {
      const runtime = getWebRuntime()
      c.header('cache-control', 'no-store')
      return c.json({
        ok: true as const,
        status: 'alive' as const,
        mode: runtime.config.mode,
      })
    },
  )

  router.get(
    '/readyz',
    describeRoute({
      operationId: 'getReadyz',
      summary: 'Kubernetes readiness probe verifying database connectivity and schema migrations',
      responses: {
        200: jsonDoc('Server is ready to accept traffic', readinessResponseSchema),
        503: jsonDoc('Server is draining or database schema is not ready', readinessResponseSchema),
      },
    }),
    async (c) => {
      const runtime = getWebRuntime()
      c.header('cache-control', 'no-store')
      if (runtime.isShuttingDown()) {
        return c.json(
          {
            ok: false,
            status: 'draining' as const,
            mode: runtime.config.mode,
            checks: {
              database: 'draining' as const,
              schema: 'draining' as const,
            },
          },
          503,
        )
      }

      try {
        const db = await runtime.getDb()
        await db.checkSchemaReady()
        return c.json({
          ok: true,
          status: 'ready' as const,
          mode: runtime.config.mode,
          checks: {
            database: 'ok' as const,
            schema: 'ok' as const,
          },
        })
      } catch (error) {
        const message = sanitizeProbeError(error)
        webLogger.withMetadata({ error: message }).warn('difflab-web.readyz.failed')
        return c.json(
          {
            ok: false,
            status: 'not_ready' as const,
            mode: runtime.config.mode,
            checks: {
              database: 'error' as const,
              schema: 'error' as const,
            },
            error: message,
          },
          503,
        )
      }
    },
  )

  return router
}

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

// Helpers ---------------------------------------------------------------------
function sanitizeProbeError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return raw.replace(CREDENTIAL_URL_PATTERN, '$1[redacted]@')
}
