import { Hono } from 'hono'
import { describeRoute, validator } from 'hono-openapi'
import { annotateWideEvent } from 'utils/logx'
import { SandboxRunnerService } from '../../sandboxes/runner-service.js'
import { SandboxService } from '../../sandboxes/service.js'
import { apiErrorResponseSchema } from '../dtos/error.js'
import {
  cancelDispatchJobRequestSchema,
  cancelDispatchJobResponseSchema,
  claimNextJobResponseSchema,
  completeJobRequestSchema,
  dispatchFlowRequestSchema,
  dispatchFlowResponseSchema,
  dispatchJobResponseSchema,
  failJobRequestSchema,
  flowDispatchJobDTO,
  heartbeatJobRequestSchema,
  heartbeatJobResponseSchema,
  retryDispatchJobRequestSchema,
  startJobRequestSchema,
} from '../dtos/flows.js'
import {
  acquireSandboxRequestSchema,
  acquireSandboxResponseSchema,
  deleteRunnerResponseSchema,
  endSandboxSessionResponseSchema,
  heartbeatRunnerRequestSchema,
  listRunnersResponseSchema,
  listSandboxSessionsResponseSchema,
  mintRunnerTokenRequestSchema,
  mintRunnerTokenResponseSchema,
  registerRunnerRequestSchema,
  registerRunnerResponseSchema,
  releaseSandboxResponseSchema,
  runnerStateResponseSchema,
  sandboxesOverviewDTO,
  sandboxesOverviewResponseSchema,
  sandboxPolicyDTO,
  sandboxPolicyResponseSchema,
  sandboxRunnerDTO,
  sandboxSessionDTO,
  sandboxStatusResponseSchema,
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
/** Create the `/api/sandboxes` route group (overview, policy, dispatch, runners, and SSH acquire). */
export function createSandboxRoutes(
  sandboxService = new SandboxService(),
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
      summary: 'Enqueue a flow job with local-first routing and optional remote sandbox fallback',
      responses: {
        202: jsonDoc('Dispatched flow job and routing decision', dispatchFlowResponseSchema),
        400: jsonDoc('Invalid request payload', apiErrorResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Organization or workspace not found', apiErrorResponseSchema),
        503: jsonDoc('Remote sandbox provider unavailable', apiErrorResponseSchema),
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
      const job = await runnerService.getJob(session, c.req.param('jobId') ?? '')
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
      const res = await runnerService.cancelJob(session, c.req.param('jobId') ?? '', body.reason)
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
      const job = await runnerService.retryJob(session, c.req.param('jobId') ?? '', body)
      return c.json({ job: flowDispatchJobDTO.toDTO(job) })
    },
  )

  router.get(
    '/runners',
    describeRoute({
      operationId: 'listSandboxRunners',
      summary: 'List local and remote sandbox runners registered under an organization',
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
      summary: 'Dismiss and delete an idle or offline sandbox runner registration',
      responses: {
        200: jsonDoc('Deleted runner', deleteRunnerResponseSchema),
        400: jsonDoc('Runner currently executing active flows', apiErrorResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Runner not found', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const session = authService.requireSession(c)
      const result = await runnerService.deleteRunner(session, c.req.param('runnerId') ?? '')
      return c.json(result)
    },
  )

  router.post(
    '/runners/token',
    describeRoute({
      operationId: 'mintSandboxRunnerToken',
      summary: 'Mint a scoped sandbox_runner JWT restricted strictly to /api/sandboxes/runners/*',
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
    '/runners/register',
    describeRoute({
      operationId: 'registerSandboxRunner',
      summary: 'HTTP fallback runner registration for proxy-restricted environments',
      responses: {
        200: jsonDoc('Registered runner', registerRunnerResponseSchema),
        400: jsonDoc('Invalid payload', apiErrorResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
      },
    }),
    validator('json', registerRunnerRequestSchema, handleValidationFailure),
    async (c) => {
      const session = authService.requireSession(c)
      const body = c.req.valid('json')
      const registered = await runnerService.registerRunner(session, body)
      return c.json({
        runner: sandboxRunnerDTO.toDTO(registered.runner),
        heartbeatIntervalMs: registered.heartbeatIntervalMs,
        presenceLeaseTtlMs: registered.presenceLeaseTtlMs,
        jobLeaseTtlMs: registered.jobLeaseTtlMs,
        maxSocketLifetimeMs: registered.maxSocketLifetimeMs,
      })
    },
  )

  router.post(
    '/runners/:runnerId/heartbeat',
    describeRoute({
      operationId: 'heartbeatSandboxRunner',
      summary: 'HTTP fallback runner presence heartbeat',
      responses: {
        200: jsonDoc('Updated runner', runnerStateResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Runner not found', apiErrorResponseSchema),
      },
    }),
    validator('json', heartbeatRunnerRequestSchema, handleValidationFailure),
    async (c) => {
      const session = authService.requireSession(c)
      const body = c.req.valid('json')
      const runner = await runnerService.heartbeatRunner(
        session,
        c.req.param('runnerId') ?? '',
        body,
      )
      return c.json({ runner: sandboxRunnerDTO.toDTO(runner) })
    },
  )

  router.post(
    '/runners/:runnerId/claim',
    describeRoute({
      operationId: 'claimSandboxRunnerJob',
      summary: 'HTTP fallback atomic job claim for proxy-restricted or serverless environments',
      responses: {
        200: jsonDoc('Claimed job or empty poll result', claimNextJobResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Runner not found', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const session = authService.requireSession(c)
      const claimed = await runnerService.claimNextJob(session, c.req.param('runnerId') ?? '')
      if (!claimed) {
        return c.json({
          job: null,
          leaseToken: null,
          leaseExpiresAt: null,
          nextPollMs: 3_000,
        })
      }
      return c.json({
        job: flowDispatchJobDTO.toDTO(claimed.job),
        leaseToken: claimed.leaseToken,
        leaseExpiresAt: claimed.leaseExpiresAt,
        ...(claimed.syncToken ? { syncToken: claimed.syncToken } : {}),
        nextPollMs: 1_000,
      })
    },
  )

  router.post(
    '/runners/:runnerId/disconnect',
    describeRoute({
      operationId: 'disconnectSandboxRunner',
      summary: 'HTTP fallback clean runner disconnect',
      responses: {
        200: jsonDoc('Disconnected runner', runnerStateResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Runner not found', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const session = authService.requireSession(c)
      const runner = await runnerService.disconnectRunner(session, c.req.param('runnerId') ?? '')
      return c.json({ runner: sandboxRunnerDTO.toDTO(runner) })
    },
  )

  router.post(
    '/runners/jobs/:jobId/start',
    describeRoute({
      operationId: 'startRunnerJob',
      summary: 'HTTP fallback job start notification',
      responses: {
        200: jsonDoc('Running job', dispatchJobResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        409: jsonDoc('Stale lease token', apiErrorResponseSchema),
      },
    }),
    validator('json', startJobRequestSchema, handleValidationFailure),
    async (c) => {
      const session = authService.requireSession(c)
      const body = c.req.valid('json')
      const job = await runnerService.markJobStarted(session, c.req.param('jobId') ?? '', body)
      return c.json({ job: flowDispatchJobDTO.toDTO(job) })
    },
  )

  router.post(
    '/runners/jobs/:jobId/heartbeat',
    describeRoute({
      operationId: 'heartbeatRunnerJob',
      summary: 'HTTP fallback job lease renewal',
      responses: {
        200: jsonDoc('Renewed job lease', heartbeatJobResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        409: jsonDoc('Stale lease token', apiErrorResponseSchema),
      },
    }),
    validator('json', heartbeatJobRequestSchema, handleValidationFailure),
    async (c) => {
      const session = authService.requireSession(c)
      const body = c.req.valid('json')
      const renewed = await runnerService.renewJobLease(session, c.req.param('jobId') ?? '', body)
      return c.json(renewed)
    },
  )

  router.post(
    '/runners/jobs/:jobId/complete',
    describeRoute({
      operationId: 'completeRunnerJob',
      summary: 'HTTP fallback job completion notification',
      responses: {
        200: jsonDoc('Completed job', dispatchJobResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        409: jsonDoc('Stale lease token', apiErrorResponseSchema),
      },
    }),
    validator('json', completeJobRequestSchema, handleValidationFailure),
    async (c) => {
      const session = authService.requireSession(c)
      const body = c.req.valid('json')
      const job = await runnerService.markJobCompleted(session, c.req.param('jobId') ?? '', body)
      return c.json({ job: flowDispatchJobDTO.toDTO(job) })
    },
  )

  router.post(
    '/runners/jobs/:jobId/fail',
    describeRoute({
      operationId: 'failRunnerJob',
      summary: 'HTTP fallback job failure notification',
      responses: {
        200: jsonDoc('Failed job', dispatchJobResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        409: jsonDoc('Stale lease token', apiErrorResponseSchema),
      },
    }),
    validator('json', failJobRequestSchema, handleValidationFailure),
    async (c) => {
      const session = authService.requireSession(c)
      const body = c.req.valid('json')
      const job = await runnerService.markJobFailed(session, c.req.param('jobId') ?? '', body)
      return c.json({ job: flowDispatchJobDTO.toDTO(job) })
    },
  )

  router.post(
    '/acquire',
    describeRoute({
      operationId: 'acquireSandbox',
      summary: 'Acquire or reuse a persistent user sandbox and sign a short-lived SSH User CA cert',
      responses: {
        200: jsonDoc('Sandbox connection handle', acquireSandboxResponseSchema),
        400: jsonDoc('Invalid request or public key', apiErrorResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Organization or workspace not found', apiErrorResponseSchema),
        503: jsonDoc('Sandbox provider unavailable', apiErrorResponseSchema),
        426: jsonDoc('Upgrade required', apiErrorResponseSchema),
      },
    }),
    validator('json', acquireSandboxRequestSchema, handleValidationFailure),
    async (c) => {
      const session = authService.requireSession(c)
      const body = c.req.valid('json')
      annotateWideEvent({
        organization_slug: body.orgSlug,
        workspace_key: body.workspaceKey,
        mux_backend: body.muxBackend,
      })
      const handle = await sandboxService.acquire(session, body)
      annotateWideEvent({
        sandbox_id: handle.sandboxId,
        sandbox_status: handle.status,
      })
      return c.json(handle)
    },
  )

  router.get(
    '/:id/status',
    describeRoute({
      operationId: 'getSandboxStatus',
      summary: 'Inspect the live status of a provisioned sandbox',
      responses: {
        200: jsonDoc('Sandbox status', sandboxStatusResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Sandbox not found', apiErrorResponseSchema),
        503: jsonDoc('Sandbox provider unavailable', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const session = authService.requireSession(c)
      const status = await sandboxService.getStatus(session, c.req.param('id') ?? '')
      return c.json(status)
    },
  )

  router.post(
    '/:id/release',
    describeRoute({
      operationId: 'releaseSandbox',
      summary: 'Release or stop a provisioned sandbox',
      responses: {
        200: jsonDoc('Release confirmation', releaseSandboxResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Sandbox not found', apiErrorResponseSchema),
        503: jsonDoc('Sandbox provider unavailable', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const session = authService.requireSession(c)
      const result = await sandboxService.release(session, c.req.param('id') ?? '')
      return c.json(result)
    },
  )

  router.get(
    '/:id/sessions',
    describeRoute({
      operationId: 'listSandboxSessions',
      summary: 'List active and ended mux sessions for a sandbox (owner or org admin)',
      responses: {
        200: jsonDoc('Sandbox sessions', listSandboxSessionsResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Sandbox not found', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const session = authService.requireSession(c)
      const sessions = await sandboxService.listSessions(session, c.req.param('id') ?? '')
      return c.json({ sessions: sessions.map(sandboxSessionDTO.toDTO) })
    },
  )

  router.post(
    '/:id/sessions/:sessionId/end',
    describeRoute({
      operationId: 'endSandboxSession',
      summary: 'Mark an active sandbox mux session ended (owner or org admin)',
      responses: {
        200: jsonDoc('Ended sandbox session', endSandboxSessionResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Sandbox or session not found', apiErrorResponseSchema),
      },
    }),
    async (c) => {
      const session = authService.requireSession(c)
      const ended = await sandboxService.endSession(
        session,
        c.req.param('id') ?? '',
        c.req.param('sessionId') ?? '',
      )
      return c.json({ session: sandboxSessionDTO.toDTO(ended) })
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
      const config = await sandboxService.getWorkstationConfig(
        session,
        c.req.param('orgSlug') ?? '',
      )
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
      const config = await sandboxService.upsertWorkstationConfig(
        session,
        c.req.param('orgSlug') ?? '',
        body,
      )
      return c.json({ config: workstationConfigDTO.toDTO(config) })
    },
  )

  return router
}
