import { Hono } from 'hono'
import { describeRoute, validator } from 'hono-openapi'
import { annotateWideEvent } from 'utils/logx'
import { SandboxRunnerService } from '../../sandboxes/runner-service.js'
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
  deleteRunnerResponseSchema,
  heartbeatRunnerRequestSchema,
  listRunnersResponseSchema,
  mintRunnerTokenRequestSchema,
  mintRunnerTokenResponseSchema,
  registerRunnerRequestSchema,
  registerRunnerResponseSchema,
  releaseSandboxRequestSchema,
  releaseSandboxResponseSchema,
  runnerStateResponseSchema,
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
/** Create the `/api/sandboxes` route group (overview, policy, dispatch, K8s sandboxes, and HTTP/SSE runners). */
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
        'Load org-level online developer workstations, remote Kubernetes sandboxes, nested running flows, unassigned jobs, and policy',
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
      summary: 'Enqueue a flow job with local-first routing and Kubernetes sandbox fallback',
      responses: {
        202: jsonDoc('Dispatched flow job and routing decision', dispatchFlowResponseSchema),
        400: jsonDoc('Invalid request payload', apiErrorResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Organization or workspace not found', apiErrorResponseSchema),
        503: jsonDoc('Kubernetes sandbox runtime unavailable', apiErrorResponseSchema),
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
      summary: 'Cancel a queued, claimed, or running dispatch job and release its K8s sandbox',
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
      summary:
        'Requeue an interrupted or failed dispatch job (optionally onto a remote K8s sandbox)',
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
      summary: 'List local and remote sandbox runners registered for the active organization',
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

  router.get('/runners/stream', async (c) => {
    const session = authService.requireSession(c)
    const runnerId = c.req.query('runnerId') || null
    return await runnerService.createRunnerSseStream(session, runnerId, c.req.raw.signal)
  })

  router.delete(
    '/runners/:runnerId',
    describeRoute({
      operationId: 'deleteSandboxRunner',
      summary: 'Remove a sandbox runner registration',
      responses: {
        200: jsonDoc('Deleted runner', deleteRunnerResponseSchema),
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
      summary: 'Mint a scoped sandbox_runner JWT for outbound runner authentication',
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
      summary: 'Register or refresh a local host or remote K8s runner daemon over HTTP',
      responses: {
        200: jsonDoc('Registered runner and lease intervals', registerRunnerResponseSchema),
        400: jsonDoc('Invalid request', apiErrorResponseSchema),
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
      })
    },
  )

  router.post(
    '/runners/:runnerId/heartbeat',
    describeRoute({
      operationId: 'heartbeatSandboxRunner',
      summary: 'Refresh runner presence and active job count',
      responses: {
        200: jsonDoc('Updated runner state', runnerStateResponseSchema),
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
      summary: 'Atomically claim the next eligible queued job for a runner',
      responses: {
        200: jsonDoc('Claimed job or empty poll', claimNextJobResponseSchema),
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
          nextPollMs: 15_000,
        })
      }
      return c.json({
        job: flowDispatchJobDTO.toDTO(claimed.job),
        leaseToken: claimed.leaseToken,
        ...(claimed.syncToken ? { syncToken: claimed.syncToken } : {}),
        nextPollMs: 15_000,
      })
    },
  )

  router.post(
    '/runners/:runnerId/disconnect',
    describeRoute({
      operationId: 'disconnectSandboxRunner',
      summary: 'Mark a runner offline cleanly on graceful shutdown',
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
      operationId: 'markRunnerJobStarted',
      summary: 'Mark a claimed dispatch job started under its lease token',
      responses: {
        200: jsonDoc('Started dispatch job', dispatchJobResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        409: jsonDoc('Stale lease token (job fenced)', apiErrorResponseSchema),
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
      summary: 'Renew a running job lease token and report phase progress',
      responses: {
        200: jsonDoc('Renewed job lease', heartbeatJobResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        409: jsonDoc('Stale lease token (job fenced)', apiErrorResponseSchema),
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
      summary: 'Mark a running dispatch job completed and record flow metrics',
      responses: {
        200: jsonDoc('Completed dispatch job', dispatchJobResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        409: jsonDoc('Stale lease token (job fenced)', apiErrorResponseSchema),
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
      summary: 'Mark a running dispatch job failed with error message and optional log tail',
      responses: {
        200: jsonDoc('Failed dispatch job', dispatchJobResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        409: jsonDoc('Stale lease token (job fenced)', apiErrorResponseSchema),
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
    '/:id/release',
    describeRoute({
      operationId: 'releaseSandbox',
      summary: 'Release or hibernate a provisioned remote Kubernetes sandbox',
      responses: {
        200: jsonDoc('Release confirmation', releaseSandboxResponseSchema),
        401: jsonDoc('Unauthorized', apiErrorResponseSchema),
        403: jsonDoc('Forbidden', apiErrorResponseSchema),
        404: jsonDoc('Sandbox not found', apiErrorResponseSchema),
        503: jsonDoc('Kubernetes sandbox runtime unavailable', apiErrorResponseSchema),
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
