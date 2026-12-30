import { create } from '@bufbuild/protobuf'
import { Code, ConnectError, type ConnectRouter, type HandlerContext } from '@connectrpc/connect'
import type { ExecutionJob, ExecutionRunner, ExecutionSandbox } from 'difflab-db'
import {
  AcquireSandboxResponseSchema,
  CancelJobResponseSchema,
  ClaimJobResponseSchema,
  CompleteJobResponseSchema,
  DispatchJobResponseSchema,
  ExecutionJobSchema,
  ExecutionService,
  fromProtoEnvironment,
  fromProtoJobKind,
  fromProtoJobStatus,
  fromProtoRuntimeKind,
  fromProtoTargetEnvironment,
  GetJobResponseSchema,
  HeartbeatJobResponseSchema,
  JobUsageSchema,
  ListRunnersResponseSchema,
  ListSandboxesResponseSchema,
  RegisterRunnerResponseSchema,
  ReleaseSandboxResponseSchema,
  RevokeRunnerResponseSchema,
  RunnerInfoSchema,
  RunnerService,
  SandboxInstanceSchema,
  SandboxService,
  toProtoCallbackStatus,
  toProtoEnvironment,
  toProtoJobKind,
  toProtoJobStatus,
  toProtoRunnerStatus,
  toProtoRuntimeKind,
  toProtoSandboxStatus,
  toProtoTargetEnvironment,
  WatchAssignmentsResponseSchema,
} from 'sandbox/gen'
import {
  verifyConnectRunnerToken,
  verifySandboxServiceToken,
  type VerifiedConnectRunnerClaims,
  type VerifiedSandboxServiceClaims,
} from 'sandbox'
import { annotateWideEvent, resolveRequestId, runWithWideEvent, type ILogLayer } from 'utils/logx'
import type { SandboxApiConfig } from './config.js'
import type { SandboxApiService } from './service.js'

// API -------------------------------------------------------------------------
/** Register `ExecutionService`, `SandboxService`, and `RunnerService` ConnectRPC handlers. */
export function createSandboxRpcRoutes(
  service: SandboxApiService,
  config: SandboxApiConfig,
  logger: ILogLayer,
): (router: ConnectRouter) => void {
  return (router: ConnectRouter) => {
    router.service(ExecutionService, {
      async dispatchJob(req, ctx) {
        return await withRpcWideEvent(
          logger,
          'sandbox.rpc.dispatch_job',
          ctx,
          async (requestId) => {
            const auth = await requireServiceAuth(ctx, config.SANDBOX_SERVICE_JWT_SECRET)
            assertOrgScope(auth.organizationId, req.organizationId)
            if (!req.organizationId.trim() || !req.idempotencyKey.trim() || !req.flowName.trim()) {
              throw new ConnectError(
                'organization_id, idempotency_key, and flow_name are required',
                Code.InvalidArgument,
              )
            }

            const res = await service.dispatchJob({
              organizationId: req.organizationId,
              workspaceId: req.workspaceId || null,
              workspaceKey: req.workspaceKey || 'DEFAULT',
              flowRunId: req.flowRunId || undefined,
              parentFlowRunId: req.parentFlowRunId || null,
              targetUserId: req.targetUserId || null,
              requestedByUserId: req.requestedByUserId || null,
              idempotencyKey: req.idempotencyKey,
              dedupeKey: req.dedupeKey || null,
              jobKind: fromProtoJobKind(req.jobKind),
              flowName: req.flowName,
              prompt: req.prompt || null,
              command: req.command || null,
              repoUrl: req.repoUrl || null,
              repoSlug: req.repoSlug || null,
              branchName: req.branchName || null,
              sourceKind: req.sourceKind || 'web',
              externalRef: req.externalRef || null,
              targetEnvironment: fromProtoTargetEnvironment(req.targetEnvironment),
              syncToken: req.syncToken || null,
              callbackUrl: req.callbackUrl || null,
              metadataJson: req.metadataJson || null,
              requestId,
              image: req.image || null,
              localGraceMs: req.localGraceMs || undefined,
              maxAttempts: req.maxAttempts || undefined,
            })

            annotateWideEvent({
              organization_id: res.job.organizationId,
              job_id: res.job.id,
              deduplicated: res.deduplicated,
              dedupe_reason: res.dedupeReason,
            })

            return create(DispatchJobResponseSchema, {
              job: toProtoJob(res.job),
              deduplicated: res.deduplicated,
              dedupeReason: res.dedupeReason ?? '',
            })
          },
        )
      },

      async getJob(req, ctx) {
        return await withRpcWideEvent(logger, 'sandbox.rpc.get_job', ctx, async () => {
          const auth = await requireServiceAuth(ctx, config.SANDBOX_SERVICE_JWT_SECRET)
          assertOrgScope(auth.organizationId, req.organizationId)
          const job = await service.getJob(req.organizationId, req.jobId)
          if (!job) {
            throw new ConnectError(`Execution job not found: ${req.jobId}`, Code.NotFound)
          }
          return create(GetJobResponseSchema, { job: toProtoJob(job) })
        })
      },

      async cancelJob(req, ctx) {
        return await withRpcWideEvent(logger, 'sandbox.rpc.cancel_job', ctx, async () => {
          const auth = await requireServiceAuth(ctx, config.SANDBOX_SERVICE_JWT_SECRET)
          assertOrgScope(auth.organizationId, req.organizationId)
          const res = await service.cancelJob(
            req.organizationId,
            req.jobId,
            req.reason || undefined,
          )
          if (!res.job) {
            throw new ConnectError(`Execution job not found: ${req.jobId}`, Code.NotFound)
          }
          annotateWideEvent({ job_id: res.job.id, canceled: res.canceled })
          return create(CancelJobResponseSchema, {
            job: toProtoJob(res.job),
            canceled: res.canceled,
          })
        })
      },
    })

    router.service(SandboxService, {
      async listSandboxes(req, ctx) {
        return await withRpcWideEvent(logger, 'sandbox.rpc.list_sandboxes', ctx, async () => {
          const auth = await requireServiceAuth(ctx, config.SANDBOX_SERVICE_JWT_SECRET)
          assertOrgScope(auth.organizationId, req.organizationId)
          const sandboxes = await service.listSandboxes(req.organizationId, {
            workspaceId: req.workspaceId || undefined,
            includeTerminated: req.includeTerminated,
          })
          return create(ListSandboxesResponseSchema, {
            sandboxes: sandboxes.map(toProtoSandbox),
          })
        })
      },

      async acquireSandbox(req, ctx) {
        return await withRpcWideEvent(logger, 'sandbox.rpc.acquire_sandbox', ctx, async () => {
          const auth = await requireServiceAuth(ctx, config.SANDBOX_SERVICE_JWT_SECRET)
          assertOrgScope(auth.organizationId, req.organizationId)
          const sandbox = await service.acquireSandbox({
            organizationId: req.organizationId,
            workspaceId: req.workspaceId || null,
            jobId: req.jobId || null,
            image: req.image || undefined,
            runtimeClass: req.runtimeClass || undefined,
            env: req.env,
            command: req.command.length > 0 ? req.command : undefined,
          })
          annotateWideEvent({ sandbox_id: sandbox.id, runtime_kind: sandbox.runtimeKind })
          return create(AcquireSandboxResponseSchema, { sandbox: toProtoSandbox(sandbox) })
        })
      },

      async releaseSandbox(req, ctx) {
        return await withRpcWideEvent(logger, 'sandbox.rpc.release_sandbox', ctx, async () => {
          const auth = await requireServiceAuth(ctx, config.SANDBOX_SERVICE_JWT_SECRET)
          assertOrgScope(auth.organizationId, req.organizationId)
          const res = await service.releaseSandbox(req.organizationId, req.sandboxId, {
            hibernate: req.hibernate,
          })
          if (!res.sandbox) {
            throw new ConnectError(`Sandbox not found: ${req.sandboxId}`, Code.NotFound)
          }
          return create(ReleaseSandboxResponseSchema, {
            sandbox: toProtoSandbox(res.sandbox),
            released: res.released,
          })
        })
      },
    })

    router.service(RunnerService, {
      async listRunners(req, ctx) {
        return await withRpcWideEvent(logger, 'sandbox.rpc.list_runners', ctx, async () => {
          const auth = await requireServiceAuth(ctx, config.SANDBOX_SERVICE_JWT_SECRET)
          assertOrgScope(auth.organizationId, req.organizationId)
          const runners = await service.listRunners(req.organizationId, {
            includeOffline: req.includeOffline,
          })
          return create(ListRunnersResponseSchema, {
            runners: runners.map(toProtoRunner),
          })
        })
      },

      async revokeRunner(req, ctx) {
        return await withRpcWideEvent(logger, 'sandbox.rpc.revoke_runner', ctx, async () => {
          const auth = await requireServiceAuth(ctx, config.SANDBOX_SERVICE_JWT_SECRET)
          assertOrgScope(auth.organizationId, req.organizationId)
          const res = await service.revokeRunner(req.organizationId, req.runnerId)
          if (!res.runner) {
            throw new ConnectError(`Runner not found: ${req.runnerId}`, Code.NotFound)
          }
          return create(RevokeRunnerResponseSchema, {
            runner: toProtoRunner(res.runner),
            revoked: res.revoked,
          })
        })
      },

      async registerRunner(req, ctx) {
        return await withRpcWideEvent(logger, 'sandbox.rpc.register_runner', ctx, async () => {
          const caller = await requireRunnerOrServiceAuth(ctx, config.SANDBOX_SERVICE_JWT_SECRET)
          const orgId = caller.kind === 'runner' ? caller.claims.organizationId : req.organizationId
          assertOrgScope(orgId, req.organizationId)

          const env =
            caller.kind === 'runner'
              ? caller.claims.environment
              : (fromProtoEnvironment(req.environment) ?? 'remote')
          const userId =
            caller.kind === 'runner'
              ? caller.claims.userId
              : env === 'local'
                ? req.userId.trim() || null
                : null
          const runtimeKind =
            fromProtoRuntimeKind(req.runtimeKind) ?? (env === 'local' ? 'host' : 'docker')

          if (env === 'local' && !userId) {
            throw new ConnectError(
              'Local runner registration requires user_id',
              Code.InvalidArgument,
            )
          }

          const res = await service.registerRunner({
            organizationId: orgId,
            userId,
            sandboxId:
              (caller.kind === 'runner' ? caller.claims.sandboxId : null) || req.sandboxId || null,
            runnerKey: req.runnerKey || `${env}-${userId ?? 'remote'}`,
            displayName: req.displayName || req.runnerKey || 'Difflab Runner',
            environment: env,
            runtimeKind,
            muxBackend:
              req.muxBackend === 'herdr' || req.muxBackend === 'tmux' ? req.muxBackend : 'none',
            maxConcurrency: req.maxConcurrency > 0 ? req.maxConcurrency : 2,
          })

          annotateWideEvent({
            organization_id: orgId,
            runner_id: res.runner.id,
            environment: res.runner.environment,
            runtime_kind: res.runner.runtimeKind,
          })

          return create(RegisterRunnerResponseSchema, {
            runner: toProtoRunner(res.runner),
            heartbeatIntervalMs: res.heartbeatIntervalMs,
            presenceLeaseMs: res.presenceLeaseMs,
            jobLeaseMs: res.jobLeaseMs,
          })
        })
      },

      async *watchAssignments(req, ctx) {
        const caller = await requireRunnerOrServiceAuth(ctx, config.SANDBOX_SERVICE_JWT_SECRET)
        const orgId = caller.kind === 'runner' ? caller.claims.organizationId : req.organizationId
        assertOrgScope(orgId, req.organizationId)

        for await (const evt of service.watchAssignments(
          {
            organizationId: orgId,
            runnerId: req.runnerId,
            activeJobIds: req.activeJobIds,
          },
          ctx.signal,
        )) {
          yield create(WatchAssignmentsResponseSchema, {
            eventKind: evt.eventKind,
            jobId: evt.jobId,
            reason: evt.reason,
            timestamp: evt.timestamp,
          })
        }
      },

      async claimJob(req, ctx) {
        return await withRpcWideEvent(logger, 'sandbox.rpc.claim_job', ctx, async () => {
          const caller = await requireRunnerOrServiceAuth(ctx, config.SANDBOX_SERVICE_JWT_SECRET)
          const orgId = caller.kind === 'runner' ? caller.claims.organizationId : req.organizationId
          assertOrgScope(orgId, req.organizationId)

          const res = await service.claimJob({
            organizationId: orgId,
            runnerId: req.runnerId,
            targetJobId: req.targetJobId || null,
          })
          annotateWideEvent({
            runner_id: req.runnerId,
            claimed: res.claimed,
            job_id: res.job?.id ?? null,
          })
          return create(ClaimJobResponseSchema, {
            claimed: res.claimed,
            job: res.job ? toProtoJob(res.job) : undefined,
            leaseToken: res.leaseToken,
            leaseExpiresAt: res.leaseExpiresAt,
            syncToken: res.syncToken,
          })
        })
      },

      async heartbeatJob(req, ctx) {
        return await withRpcWideEvent(logger, 'sandbox.rpc.heartbeat_job', ctx, async () => {
          const caller = await requireRunnerOrServiceAuth(ctx, config.SANDBOX_SERVICE_JWT_SECRET)
          const orgId = caller.kind === 'runner' ? caller.claims.organizationId : req.organizationId
          assertOrgScope(orgId, req.organizationId)

          const res = await service.heartbeatJob({
            organizationId: orgId,
            runnerId: req.runnerId,
            jobId: req.jobId,
            leaseToken: req.leaseToken,
            currentPhase: req.currentPhase || null,
            markRunning: req.markRunning,
          })
          annotateWideEvent({
            job_id: req.jobId,
            runner_id: req.runnerId,
            fenced: res.fenced,
            cancel_requested: res.cancelRequested,
          })
          return create(HeartbeatJobResponseSchema, {
            ok: res.ok,
            fenced: res.fenced,
            cancelRequested: res.cancelRequested,
            leaseExpiresAt: res.leaseExpiresAt,
            message: res.message,
          })
        })
      },

      async completeJob(req, ctx) {
        return await withRpcWideEvent(logger, 'sandbox.rpc.complete_job', ctx, async () => {
          const caller = await requireRunnerOrServiceAuth(ctx, config.SANDBOX_SERVICE_JWT_SECRET)
          const orgId = caller.kind === 'runner' ? caller.claims.organizationId : req.organizationId
          assertOrgScope(orgId, req.organizationId)

          const domainStatus = fromProtoJobStatus(req.status)
          if (
            domainStatus !== 'completed' &&
            domainStatus !== 'failed' &&
            domainStatus !== 'canceled' &&
            domainStatus !== 'interrupted'
          ) {
            throw new ConnectError(
              `Invalid terminal status for CompleteJob: ${domainStatus}`,
              Code.InvalidArgument,
            )
          }

          const usageJson = req.usage
            ? JSON.stringify({
                durationMs: Number(req.usage.durationMs),
                tokensInput: Number(req.usage.tokensInput),
                tokensOutput: Number(req.usage.tokensOutput),
                tokensCached: Number(req.usage.tokensCached),
                costUsdMicros: Number(req.usage.costUsdMicros),
                ...(req.usage.modelUsageJson
                  ? { modelUsage: safeJsonParse(req.usage.modelUsageJson) }
                  : {}),
              })
            : null

          const res = await service.completeJob({
            organizationId: orgId,
            runnerId: req.runnerId,
            jobId: req.jobId,
            leaseToken: req.leaseToken,
            status: domainStatus,
            exitCode: req.hasExitCode ? req.exitCode : null,
            errorMessage: req.errorMessage || null,
            logTail: req.logTail || null,
            usageJson,
          })
          annotateWideEvent({
            job_id: req.jobId,
            runner_id: req.runnerId,
            status: domainStatus,
            fenced: res.fenced,
          })
          return create(CompleteJobResponseSchema, {
            ok: res.ok,
            fenced: res.fenced,
            job: res.job ? toProtoJob(res.job) : undefined,
          })
        })
      },
    })
  }
}

// Helpers ---------------------------------------------------------------------
async function withRpcWideEvent<T>(
  logger: ILogLayer,
  eventName: string,
  ctx: HandlerContext,
  fn: (requestId: string) => Promise<T>,
): Promise<T> {
  const requestId = resolveRequestId(ctx.requestHeader)
  ctx.responseHeader.set('x-request-id', requestId)
  return await runWithWideEvent(logger, eventName, { request_id: requestId }, () => fn(requestId))
}

function extractBearerToken(headers: Headers): string {
  const auth = headers.get('authorization')?.trim() ?? ''
  if (!auth.toLowerCase().startsWith('bearer ')) return ''
  return auth.slice(7).trim()
}

async function requireServiceAuth(
  ctx: HandlerContext,
  secret: string,
): Promise<VerifiedSandboxServiceClaims> {
  const token = extractBearerToken(ctx.requestHeader)
  const claims = await verifySandboxServiceToken(token, secret)
  if (!claims) {
    throw new ConnectError('Valid sandbox service JWT is required', Code.Unauthenticated)
  }
  return claims
}

async function requireRunnerOrServiceAuth(
  ctx: HandlerContext,
  secret: string,
): Promise<
  | { readonly kind: 'runner'; readonly claims: VerifiedConnectRunnerClaims }
  | { readonly kind: 'service'; readonly claims: VerifiedSandboxServiceClaims }
> {
  const token = extractBearerToken(ctx.requestHeader)
  const runnerClaims = await verifyConnectRunnerToken(token, secret)
  if (runnerClaims) return { kind: 'runner', claims: runnerClaims }
  const serviceClaims = await verifySandboxServiceToken(token, secret)
  if (serviceClaims) return { kind: 'service', claims: serviceClaims }
  throw new ConnectError('Valid runner or service JWT is required', Code.Unauthenticated)
}

function assertOrgScope(scopedOrgId: string | null, requestedOrgId: string): void {
  if (scopedOrgId && requestedOrgId && scopedOrgId !== requestedOrgId) {
    throw new ConnectError('Token organization scope does not match request', Code.PermissionDenied)
  }
}

function toProtoJob(job: ExecutionJob) {
  let usage: ReturnType<typeof create<typeof JobUsageSchema>> | undefined
  if (job.usageJson) {
    const parsed = safeJsonParse(job.usageJson) as Record<string, unknown> | null
    if (parsed) {
      usage = create(JobUsageSchema, {
        durationMs: BigInt(Number(parsed.durationMs ?? 0)),
        tokensInput: BigInt(Number(parsed.tokensInput ?? 0)),
        tokensOutput: BigInt(Number(parsed.tokensOutput ?? 0)),
        tokensCached: BigInt(Number(parsed.tokensCached ?? 0)),
        costUsdMicros: BigInt(Number(parsed.costUsdMicros ?? 0)),
        modelUsageJson: parsed.modelUsage ? JSON.stringify(parsed.modelUsage) : '',
      })
    }
  }

  return create(ExecutionJobSchema, {
    id: job.id,
    organizationId: job.organizationId,
    workspaceId: job.workspaceId ?? '',
    workspaceKey: job.workspaceKey,
    flowRunId: job.flowRunId,
    parentFlowRunId: job.parentFlowRunId ?? '',
    targetUserId: job.targetUserId ?? '',
    requestedByUserId: job.requestedByUserId ?? '',
    idempotencyKey: job.idempotencyKey,
    dedupeKey: job.dedupeKey ?? '',
    jobKind: toProtoJobKind(job.jobKind),
    flowName: job.flowName,
    prompt: job.prompt ?? '',
    command: job.command ?? '',
    repoUrl: job.repoUrl ?? '',
    repoSlug: job.repoSlug ?? '',
    branchName: job.branchName ?? '',
    sourceKind: job.sourceKind,
    externalRef: job.externalRef ?? '',
    targetEnvironment: toProtoTargetEnvironment(job.targetEnvironment),
    assignedEnvironment: toProtoEnvironment(job.assignedEnvironment),
    runtimeKind: toProtoRuntimeKind(job.runtimeKind),
    runnerId: job.runnerId ?? '',
    sandboxId: job.sandboxId ?? '',
    sandboxExternalRef: job.sandboxExternalRef ?? '',
    status: toProtoJobStatus(job.status),
    currentPhase: job.currentPhase ?? '',
    attemptCount: job.attemptCount,
    maxAttempts: job.maxAttempts,
    exitCode: job.exitCode ?? 0,
    hasExitCode: job.exitCode !== null,
    errorMessage: job.errorMessage ?? '',
    logTail: job.logTail ?? '',
    callbackUrl: job.callbackUrl ?? '',
    callbackStatus: toProtoCallbackStatus(job.callbackStatus),
    callbackAttempts: job.callbackAttempts,
    callbackLastError: job.callbackLastError ?? '',
    requestId: job.requestId ?? '',
    metadataJson: job.metadataJson ?? '',
    usage,
    createdAt: job.createdAt,
    startedAt: job.startedAt ?? '',
    completedAt: job.completedAt ?? '',
    updatedAt: job.updatedAt,
  })
}

function toProtoSandbox(sb: ExecutionSandbox) {
  return create(SandboxInstanceSchema, {
    id: sb.id,
    organizationId: sb.organizationId,
    workspaceId: sb.workspaceId ?? '',
    environment: toProtoEnvironment(sb.environment),
    runtimeKind: toProtoRuntimeKind(sb.runtimeKind),
    externalRef: sb.externalRef,
    runtimeClass: sb.runtimeClass,
    status: toProtoSandboxStatus(sb.status),
    image: sb.image ?? '',
    createdAt: sb.createdAt,
    updatedAt: sb.updatedAt,
    lastActiveAt: sb.lastActiveAt ?? '',
  })
}

function toProtoRunner(runner: ExecutionRunner) {
  return create(RunnerInfoSchema, {
    id: runner.id,
    organizationId: runner.organizationId,
    userId: runner.userId ?? '',
    sandboxId: runner.sandboxId ?? '',
    runnerKey: runner.runnerKey,
    displayName: runner.displayName,
    environment: toProtoEnvironment(runner.environment),
    runtimeKind: toProtoRuntimeKind(runner.runtimeKind),
    muxBackend: runner.muxBackend,
    maxConcurrency: runner.maxConcurrency,
    activeJobs: runner.activeJobs,
    status: toProtoRunnerStatus(runner.status),
    lastHeartbeatAt: runner.lastHeartbeatAt,
    presenceExpiresAt: runner.presenceExpiresAt,
    createdAt: runner.createdAt,
    updatedAt: runner.updatedAt,
  })
}

function safeJsonParse(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}
