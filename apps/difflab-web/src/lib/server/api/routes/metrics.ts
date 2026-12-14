import { Hono } from 'hono'
import { describeRoute, validator } from 'hono-openapi'
import { annotateWideEvent } from 'utils/logx'
import { MetricsService } from '../services/metrics/index.js'
import { apiErrorResponseSchema } from '../dtos/error.js'
import {
  metricsQueryParamsSchema,
  metricsResponseSchema,
  patchMetricsAttributionRequestSchema,
  patchMetricsAttributionResponseDTO,
  patchMetricsAttributionResponseSchema,
} from '../dtos/metrics.js'
import { createRequireAuthMiddleware, handleValidationFailure } from '../middleware/index.js'
import { AuthService } from '../services/auth.js'
import type { ApiEnv } from '../types.js'
import { jsonDoc } from './docs.js'

// API -------------------------------------------------------------------------
/** Create the `/api/metrics` route group (`GET /api/metrics` and `PATCH /api/metrics/:flowRunId`). */
export function createMetricsRoutes(
  metricsService = new MetricsService(),
  authService = new AuthService(),
): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>()

  router.use('*', createRequireAuthMiddleware(authService))

  router.get(
    '/',
    describeRoute({
      operationId: 'getMetrics',
      summary: 'Query scoped flow and engineering metrics (JSON or CSV)',
      responses: {
        200: jsonDoc('Scoped metrics response', metricsResponseSchema),
        400: jsonDoc('Invalid query parameters', apiErrorResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        426: jsonDoc('Upgrade required', apiErrorResponseSchema),
      },
    }),
    validator('query', metricsQueryParamsSchema, handleValidationFailure),
    async (c) => {
      const session = authService.requireSession(c)
      const query = c.req.valid('query')
      annotateWideEvent({
        workspace_key: query.workspaceKey,
        repo_filter: query.repoFilter,
        granularity: query.granularity,
        flow_name: query.flowName,
      })

      const payload = await metricsService.queryMetrics(session, query)
      if (query.format === 'csv') {
        const csv = metricsService.formatCsv(payload)
        return new Response(csv, {
          status: 200,
          headers: {
            'content-type': 'text/csv; charset=utf-8',
            'content-disposition': `attachment; filename="difflab-metrics-${query.granularity}.csv"`,
          },
        })
      }

      return c.json(payload)
    },
  )

  router.patch(
    '/:flowRunId',
    describeRoute({
      operationId: 'overrideFlowRunAttribution',
      summary:
        'Override human attribution or dismiss a false-positive defect on a flow run (org admin)',
      responses: {
        200: jsonDoc('Updated flow run', patchMetricsAttributionResponseSchema),
        400: jsonDoc('Validation error', apiErrorResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden (admin required)', apiErrorResponseSchema),
        404: jsonDoc('Flow run not found', apiErrorResponseSchema),
        426: jsonDoc('Upgrade required', apiErrorResponseSchema),
      },
    }),
    validator('json', patchMetricsAttributionRequestSchema, handleValidationFailure),
    async (c) => {
      const session = authService.requireSession(c)
      const flowRunId = c.req.param('flowRunId') ?? ''
      const body = c.req.valid('json')
      annotateWideEvent({ flow_run_id: flowRunId })
      const flowRun = await metricsService.overrideAttribution(session, flowRunId, body)
      return c.json(patchMetricsAttributionResponseDTO.toDTO(flowRun))
    },
  )

  return router
}
