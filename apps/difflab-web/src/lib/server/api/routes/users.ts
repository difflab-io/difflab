import { Hono } from 'hono'
import { describeRoute, validator } from 'hono-openapi'
import { annotateWideEvent } from 'utils/logx'
import { apiErrorResponseSchema } from '../dtos/error.js'
import {
  createPersonalAccountRequestSchema,
  createPersonalAccountResponseSchema,
} from '../dtos/organizations.js'
import { createRequireAuthMiddleware, handleValidationFailure } from '../middleware/index.js'
import { AuthService } from '../services/auth.js'
import { OrganizationService } from '../services/organizations.js'
import type { ApiEnv } from '../types.js'
import { jsonDoc } from './docs.js'

// API -------------------------------------------------------------------------
/** Create the `/api/users` route group for personal account claiming. */
export function createUserRoutes(
  orgService = new OrganizationService(),
  authService = new AuthService(),
): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>()

  router.use('*', createRequireAuthMiddleware(authService))

  router.post(
    '/me/personal-account',
    describeRoute({
      operationId: 'createPersonalAccount',
      summary: 'Claim a globally unique personal handle for the authenticated user',
      responses: {
        201: jsonDoc('Created personal account', createPersonalAccountResponseSchema),
        400: jsonDoc('Validation or reserved handle error', apiErrorResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        409: jsonDoc(
          'Handle already taken or user already has a personal account',
          apiErrorResponseSchema,
        ),
        426: jsonDoc('Upgrade required', apiErrorResponseSchema),
      },
    }),
    validator('json', createPersonalAccountRequestSchema, handleValidationFailure),
    async (c) => {
      const session = authService.requireSession(c)
      const body = c.req.valid('json')
      annotateWideEvent({ personal_handle: body.handle })
      const result = await orgService.createPersonalAccount(session, body)
      return c.json(result, 201)
    },
  )

  return router
}
