import { Hono } from 'hono'
import { describeRoute, validator } from 'hono-openapi'
import { annotateWideEvent } from 'utils/logx'
import { SandboxRunnerService } from '../../sandboxes/runner-service.js'
import { apiErrorResponseSchema } from '../dtos/error.js'
import {
  cancelDispatchJobRequestSchema,
  cancelDispatchJobResponseSchema,
  dispatchFlowRequestSchema,
  dispatchFlowResponseSchema,
  dispatchJobResponseSchema,
  flowDispatchJobDTO,
  retryDispatchJobRequestSchema,
} from '../dtos/flows.js'
import {
  deleteRunnerResponseSchema,
  listRunnersResponseSchema,
  mintRunnerTokenRequestSchema,
  mintRunnerTokenResponseSchema,
  releaseSandboxRequestSchema,
  releaseSandboxResponseSchema,
  sandboxesOverviewDTO,
  sandboxesOverviewResponseSchema,
  sandboxPolicyDTO,
  sandboxPolicyResponseSchema,
  sandboxRunnerDTO,
  updateSandboxPolicyRequestSchema,
  upsertWorkstationConfigRequestSchema,
  workstationConfigDTO,
  workstationConfigResponseSchema,
} from '../dtos/sandboxes.js'
import { createRequireAuthMiddleware, handleValidationFailure } from '../middleware/index.js'
import { AuthService } from '../services/auth.js'
import type { ApiEnv } from '../types.js'
import { jsonDoc } from './docs.js'

// API -------------------------------------------------------------------------
/** Create the `/api/sandboxes` route group backed exclusively by `apps/difflab-sandbox-api` over ConnectRPC. */
export function createSandboxRoutes(
  authService = new AuthService(),
  runnerService = new SandboxRunnerService(),
): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>()

  router.use('*', createRequireAuthMiddleware(authService))

  router.get(
    '/overview',
    describeRoute({
      operationId: 'getSandboxesOverview',
      summary:
        'Load org-level online developer workstations, remote sandboxes, nested running flows, unassigned jobs, and policy',
      responses: {
        200: jsonDoc('Sandboxes overview', sandboxesOverviewResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Organization not found', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const session = authService.requireSession(c)
      const orgSlug = c.req.query('orgSlug') || undefined
      const overview = await runnerService.getOverview(session, orgSlug)
      return c.json(sandboxesOverviewDTO.toDTO(overview))
    },
  )

  router.put(
    '/policy/:orgSlug',
    describeRoute({
      operationId: 'updateSandboxPolicy',
      summary:
        'Save organization sandbox configuration (mise.toml, remote harness defaults, lease windows, and localInterruptionPolicy)',
      responses: {
        200: jsonDoc('Saved sandbox policy', sandboxPolicyResponseSchema),
        400: jsonDoc('Invalid policy payload', apiErrorResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Organization not found', apiErrorResponseSchema),
      },
    }),
    validator('json', updateSandboxPolicyRequestSchema, handleValidationFailure),
    async (c) => {
      const session = authService.requireSession(c)
      const body = c.req.valid('json')
      const policy = await runnerService.upsertOrgSandboxPolicy(
        session,
        c.req.param('orgSlug') ?? '',
        body,
      )
      return c.json({ policy: sandboxPolicyDTO.toDTO(policy) })
    },
  )

  router.post(
    '/dispatch',
    describeRoute({
      operationId: 'dispatchFlowJob',
      summary:
        'Enqueue a flow job via difflab-sandbox-api ConnectRPC with local-first routing and remote fallback',
      responses: {
        202: jsonDoc('Dispatched flow job and routing decision', dispatchFlowResponseSchema),
        400: jsonDoc('Invalid request payload', apiErrorResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Organization or workspace not found', apiErrorResponseSchema),
        503: jsonDoc('Sandbox backend unavailable', apiErrorResponseSchema),
      },
    }),
    validator('json', dispatchFlowRequestSchema, handleValidationFailure),
    async (c) => {
      const session = authService.requireSession(c)
      const body = c.req.valid('json')
      const result = await runnerService.dispatch(session, body)
      annotateWideEvent({
        dispatch_job_id: result.job.id,
        dispatch_target: result.routing.target,
        dispatch_reason: result.routing.reason,
      })
      return c.json(
        {
          job: flowDispatchJobDTO.toDTO(result.job),
          routing: result.routing,
        },
        202,
      )
    },
  )

  router.get(
    '/dispatch/:jobId',
    describeRoute({
      operationId: 'getDispatchJob',
      summary: 'Inspect the current status and metadata of a dispatched flow job',
      responses: {
        200: jsonDoc('Dispatch job', dispatchJobResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Dispatch job not found', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const session = authService.requireSession(c)
      const orgSlug = c.req.query('orgSlug') || undefined
      const job = await runnerService.getJob(session, c.req.param('jobId') ?? '', orgSlug)
      return c.json({ job: flowDispatchJobDTO.toDTO(job) })
    },
  )

  router.post(
    '/dispatch/:jobId/cancel',
    describeRoute({
      operationId: 'cancelDispatchJob',
      summary: 'Cancel a queued, leased, or running execution job',
      responses: {
        200: jsonDoc('Cancel result', cancelDispatchJobResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Dispatch job not found', apiErrorResponseSchema),
      },
    }),
    validator('json', cancelDispatchJobRequestSchema, handleValidationFailure),
    async (c) => {
      const session = authService.requireSession(c)
      const body = c.req.valid('json')
      const orgSlug = c.req.query('orgSlug') || undefined
      const res = await runnerService.cancelJob(
        session,
        c.req.param('jobId') ?? '',
        body.reason,
        orgSlug,
      )
      return c.json({
        job: flowDispatchJobDTO.toDTO(res.job),
        canceled: res.canceled,
      })
    },
  )

  router.post(
    '/dispatch/:jobId/retry',
    describeRoute({
      operationId: 'retryDispatchJob',
      summary: 'Requeue an interrupted or failed dispatch job (optionally onto a remote sandbox)',
      responses: {
        200: jsonDoc('Requeued dispatch job', dispatchJobResponseSchema),
        400: jsonDoc('Job is not retryable', apiErrorResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Dispatch job not found', apiErrorResponseSchema),
      },
    }),
    validator('json', retryDispatchJobRequestSchema, handleValidationFailure),
    async (c) => {
      const session = authService.requireSession(c)
      const body = c.req.valid('json')
      const orgSlug = c.req.query('orgSlug') || undefined
      const job = await runnerService.retryJob(session, c.req.param('jobId') ?? '', {
        ...body,
        orgSlug,
      })
      return c.json({ job: flowDispatchJobDTO.toDTO(job) })
    },
  )

  router.get(
    '/runners',
    describeRoute({
      operationId: 'listSandboxRunners',
      summary: 'List local and remote sandbox runners registered with difflab-sandbox-api',
      responses: {
        200: jsonDoc('Sandbox runners', listRunnersResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Organization not found', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const session = authService.requireSession(c)
      const runners = await runnerService.listRunners(session, c.req.query('orgSlug') || undefined)
      return c.json({ runners: runners.map(sandboxRunnerDTO.toDTO) })
    },
  )

  router.delete(
    '/runners/:runnerId',
    describeRoute({
      operationId: 'deleteSandboxRunner',
      summary: 'Revoke a sandbox runner registration via difflab-sandbox-api',
      responses: {
        200: jsonDoc('Deleted runner', deleteRunnerResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Runner not found', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const session = authService.requireSession(c)
      const orgSlug = c.req.query('orgSlug') || undefined
      const result = await runnerService.deleteRunner(
        session,
        c.req.param('runnerId') ?? '',
        orgSlug,
      )
      return c.json(result)
    },
  )

  router.post(
    '/runners/token',
    describeRoute({
      operationId: 'mintSandboxRunnerToken',
      summary: 'Mint a scoped ConnectRPC sandbox_runner JWT for apps/difflab-sandbox-api',
      responses: {
        200: jsonDoc('Scoped runner token', mintRunnerTokenResponseSchema),
        400: jsonDoc('Invalid request', apiErrorResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
      },
    }),
    validator('json', mintRunnerTokenRequestSchema, handleValidationFailure),
    async (c) => {
      const session = authService.requireSession(c)
      const body = c.req.valid('json')
      const token = await runnerService.mintRunnerToken(session, body)
      return c.json(token)
    },
  )

  router.post(
    '/:id/release',
    describeRoute({
      operationId: 'releaseSandbox',
      summary: 'Release or hibernate a provisioned remote sandbox via difflab-sandbox-api',
      responses: {
        200: jsonDoc('Release confirmation', releaseSandboxResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Sandbox not found', apiErrorResponseSchema),
        503: jsonDoc('Sandbox backend unavailable', apiErrorResponseSchema),
      },
    }),
    validator('json', releaseSandboxRequestSchema, handleValidationFailure),
    async (c) => {
      const session = authService.requireSession(c)
      const body = c.req.valid('json')
      const orgSlug = c.req.query('orgSlug') || undefined
      const result = await runnerService.releaseSandbox(session, c.req.param('id') ?? '', {
        orgSlug,
        hibernate: body.hibernate,
      })
      return c.json(result)
    },
  )

  router.get(
    '/workstations/:orgSlug',
    describeRoute({
      operationId: 'getOrgWorkstationConfig',
      summary: 'Fetch an organization workstation mise.toml and optional fnox.toml config',
      responses: {
        200: jsonDoc('Workstation config', workstationConfigResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Organization not found', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const session = authService.requireSession(c)
      const config = await runnerService.getWorkstationConfig(session, c.req.param('orgSlug') ?? '')
      return c.json({ config: config ? workstationConfigDTO.toDTO(config) : null })
    },
  )

  router.put(
    '/workstations/:orgSlug',
    describeRoute({
      operationId: 'upsertOrgWorkstationConfig',
      summary:
        'Save an organization workstation mise.toml and optional fnox.toml (no plaintext secrets)',
      responses: {
        200: jsonDoc('Saved workstation config', workstationConfigResponseSchema),
        400: jsonDoc('Invalid config payload', apiErrorResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Organization not found', apiErrorResponseSchema),
      },
    }),
    validator('json', upsertWorkstationConfigRequestSchema, handleValidationFailure),
    async (c) => {
      const session = authService.requireSession(c)
      const body = c.req.valid('json')
      const config = await runnerService.upsertWorkstationConfig(
        session,
        c.req.param('orgSlug') ?? '',
        body,
      )
      return c.json({ config: workstationConfigDTO.toDTO(config) })
    },
  )

  return router
}
