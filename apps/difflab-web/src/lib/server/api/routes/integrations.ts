import { Hono } from 'hono'
import { describeRoute } from 'hono-openapi'
import { annotateWideEvent } from 'utils/logx'
import { z } from 'zod'
import { SandboxCallbackService } from '../../sandbox/index.js'
import { apiErrorResponseSchema } from '../dtos/error.js'
import type { ApiEnv } from '../types.js'
import { jsonDoc } from './docs.js'

// Constants -------------------------------------------------------------------
const sandboxCallbackResponseSchema = z.strictObject({
  ok: z.literal(true),
  flowRunId: z.string().min(1),
  jobId: z.string().min(1),
  status: z.enum(['running', 'succeeded', 'failed', 'cancelled']),
})

// API -------------------------------------------------------------------------
/** Create the public `/api/integrations` route group (signed `standardwebhooks` sandbox callbacks). */
export function createIntegrationRoutes(
  callbackService = new SandboxCallbackService(),
): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>()

  router.post(
    '/sandbox/callback',
    describeRoute({
      operationId: 'ingestSandboxCallback',
      summary:
        'Receive and verify a signed standardwebhooks job state/completion callback from difflab-sandbox-api',
      responses: {
        200: jsonDoc('Callback processed and flow_runs updated', sandboxCallbackResponseSchema),
        401: jsonDoc('Invalid or tampered standardwebhooks signature', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const rawBody = Buffer.from(await c.req.arrayBuffer())
      const result = await callbackService.handleCallback(rawBody, c.req.raw.headers)
      annotateWideEvent({
        sandbox_callback_job_id: result.jobId,
        sandbox_callback_flow_run_id: result.flowRunId,
        sandbox_callback_status: result.status,
      })
      return c.json(result, 200)
    },
  )

  return router
}
