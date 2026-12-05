import { Hono } from 'hono'
import { describeRoute } from 'hono-openapi'
import { annotateWideEvent } from 'utils/logx'
import { apiErrorResponseSchema } from '../dtos/error.js'
import { getWorkspaceResponseSchema } from '../dtos/workspaces.js'
import { WorkspaceService } from '../services/workspaces.js'
import type { ApiEnv } from '../types.js'
import { jsonDoc } from './docs.js'

// API -------------------------------------------------------------------------
/** Create the `/api/namespaces` route group for public and authenticated `/<handle>/<workspace>` lookups. */
export function createNamespaceRoutes(workspaceService = new WorkspaceService()): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>()

  router.get(
    '/:handle/workspaces/:key',
    describeRoute({
      operationId: 'getNamespaceWorkspace',
      summary: 'Fetch a workspace by owner handle and key (allows unauthenticated read if public)',
      responses: {
        200: jsonDoc('Workspace details', getWorkspaceResponseSchema),
        400: jsonDoc('Invalid workspace key', apiErrorResponseSchema),
        401: jsonDoc('Authentication required for private workspace', apiErrorResponseSchema),
        404: jsonDoc('Workspace not found', apiErrorResponseSchema),
        426: jsonDoc('Upgrade required', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const session = c.get('session')
      const handle = c.req.param('handle')
      const key = c.req.param('key')
      annotateWideEvent({ namespace_handle: handle, workspace_key: key })
      const workspace = await workspaceService.getByHandle(session, handle, key)
      return c.json({ workspace })
    },
  )

  return router
}
