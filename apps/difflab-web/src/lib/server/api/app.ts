import { Hono } from 'hono'
import { openAPIRouteHandler } from 'hono-openapi'
import { API_VERSION } from '../runtime.js'
import { createHealthRoutes } from './health/routes.js'
import { authMiddleware, handleApiError, versionMiddleware, type ApiEnv } from './middleware.js'
import { createProjectRoutes } from './projects/routes.js'

// Constants -------------------------------------------------------------------
/** Shared OpenAPI metadata used by both `/api/openapi` and `generateSpecs`. */
export const OPENAPI_DOCUMENTATION = {
  info: {
    title: 'Difflab API',
    version: API_VERSION,
    description: 'Header-versioned JSON HTTP API served by apps/difflab-web.',
  },
}

// API -------------------------------------------------------------------------
/** Compose the mounted Hono `/api/*` application from shared middleware and resource routers. */
export function createApiApp(): Hono<ApiEnv> {
  const app = new Hono<ApiEnv>().basePath('/api')

  app.use('*', versionMiddleware)
  app.use('*', authMiddleware)
  app.onError(handleApiError)

  app.route('/health', createHealthRoutes())
  app.route('/projects', createProjectRoutes())

  app.get(
    '/openapi',
    openAPIRouteHandler(app, {
      documentation: OPENAPI_DOCUMENTATION,
    }),
  )

  return app
}

/** Singleton Hono `/api/*` application mounted inside SvelteKit. */
export const apiApp = createApiApp()
