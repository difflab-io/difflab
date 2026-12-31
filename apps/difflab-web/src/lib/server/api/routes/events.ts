import { OrganizationNotFoundError } from 'difflab-db'
import { Hono } from 'hono'
import { getWebRuntime } from '../../runtime.js'
import { getSandboxEventsBroker } from '../../sandboxes/events.js'
import { createRequireAuthMiddleware } from '../middleware/index.js'
import { AuthService } from '../services/auth.js'
import type { ApiEnv } from '../types.js'

// API -------------------------------------------------------------------------
/** Create authenticated SSE (`text/event-stream`) routes for live flow status/phase and sandbox updates. */
export function createEventsRoutes(
  topic: 'flows' | 'sandboxes',
  authService = new AuthService(),
): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>()
  router.use('*', createRequireAuthMiddleware(authService))

  router.get('/events', async (c) => {
    const session = authService.requireSession(c)
    const db = await getWebRuntime().getDb()
    let organizationId: string
    if (db.dialect === 'sqlite') {
      organizationId = 'local'
    } else {
      const orgTarget = c.req.query('orgSlug')?.trim() || session.organizationId
      const org =
        (await db.organizations.getOrganizationBySlug(orgTarget)) ??
        (await db.organizations.getOrganizationById(orgTarget))
      if (!org) {
        throw new OrganizationNotFoundError(`Organization not found: ${orgTarget}`)
      }
      organizationId = org.id
    }
    const broker = getSandboxEventsBroker()
    return await broker.createSseResponse({
      topic,
      organizationId,
      signal: c.req.raw.signal,
    })
  })

  return router
}
