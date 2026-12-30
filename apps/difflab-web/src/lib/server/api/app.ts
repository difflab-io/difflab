import { Hono } from 'hono'
import { openAPIRouteHandler } from 'hono-openapi'
import { API_VERSION } from '../runtime.js'
import {
  createAuthMiddleware,
  createErrorHandler,
  createVersionMiddleware,
  loggingMiddleware,
} from './middleware/index.js'
import { createEventsRoutes } from './routes/events.js'
import { createHealthRoutes, createProbeRoutes } from './routes/health.js'
import { createIntegrationRoutes } from './routes/integrations.js'
import { createMetricsRoutes } from './routes/metrics.js'
import { createNamespaceRoutes } from './routes/namespaces.js'
import { createOrganizationRoutes } from './routes/organizations.js'
import { createProjectRoutes } from './routes/projects.js'
import { createSandboxRoutes } from './routes/sandboxes.js'
import { createUserRoutes } from './routes/users.js'
import { createWebhookRoutes } from './routes/webhooks.js'
import { createWorkspaceRoutes } from './routes/workspaces.js'
import { SandboxRunnerService } from '../sandboxes/runner-service.js'
import { MetricsService } from './services/metrics/index.js'
import { SandboxService } from '../sandboxes/service.js'
import { WebhookService } from '../webhooks/service.js'
import { AuthService } from './services/auth.js'
import { OrganizationService } from './services/organizations.js'
import { ProjectService } from './services/projects.js'
import { VersionService } from './services/version.js'
import { WorkspaceService } from './services/workspaces.js'
import type { ApiEnv } from './types.js'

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
/** Compose the mounted Hono `/api/*` application from middleware, services, and route groups. */
export function createApiApp(): Hono<ApiEnv> {
  const app = new Hono<ApiEnv>().basePath('/api')
  const authService = new AuthService()
  const organizationService = new OrganizationService()
  const workspaceService = new WorkspaceService()
  const projectService = new ProjectService()
  const sandboxService = new SandboxService()
  const runnerService = new SandboxRunnerService()
  const webhookService = new WebhookService({ runnerService })
  const metricsService = new MetricsService()
  const versionService = new VersionService()

  app.use('*', loggingMiddleware)
  app.onError(createErrorHandler(versionService))

  // Unauthenticated, version-independent Kubernetes liveness and readiness probes.
  app.route('/', createProbeRoutes())

  app.use('*', createVersionMiddleware(versionService))
  app.use('*', createAuthMiddleware(authService))

  app.route('/health', createHealthRoutes(authService, versionService))
  app.route('/users', createUserRoutes(organizationService, authService))
  app.route('/namespaces', createNamespaceRoutes(workspaceService))
  app.route('/organizations', createOrganizationRoutes(organizationService, authService))
  app.route('/workspaces', createWorkspaceRoutes(workspaceService, authService))
  app.route('/projects', createProjectRoutes(projectService, authService))
  app.route('/integrations', createIntegrationRoutes())
  app.route('/flows', createEventsRoutes('flows', authService))
  app.route('/sandboxes', createEventsRoutes('sandboxes', authService))
  app.route('/sandboxes', createSandboxRoutes(sandboxService, authService, runnerService))
  app.route('/webhooks', createWebhookRoutes(webhookService, authService))
  app.route('/metrics', createMetricsRoutes(metricsService, authService))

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
