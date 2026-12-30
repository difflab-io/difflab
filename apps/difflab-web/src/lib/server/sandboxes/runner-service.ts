import { randomUUID } from 'node:crypto'
import {
  DEFAULT_LOCAL_JOB_LEASE_MS,
  DEFAULT_REMOTE_JOB_LEASE_MS,
  DEFAULT_RUNNER_PRESENCE_LEASE_MS,
  FlowRunModelUsageModel,
  OrganizationNotFoundError,
  WorkspaceNotFoundError,
  WorkspaceValidationError,
  type AttributionPayload,
  type ClaimedFlowDispatchJob,
  type DifflabDb,
  type DispatchAssignedTarget,
  type DispatchExecutionTarget,
  type DispatchSourceKind,
  type ExecutorType,
  type FlowDispatchJob,
  type MuxBackend,
  type Sandbox,
  type SandboxLocalInterruptionPolicy,
  type SandboxPolicy,
  type SandboxRunner,
  type SandboxRunnerEnvironment,
  type SandboxRunnerStatus,
  type SandboxSession,
  type WorkstationConfig,
} from 'difflab-db'
import { createAppLogger, type ILogLayer } from 'utils/logx'
import { serializeMiseTools, validateMiseToolsToml } from 'utils/misex'
import {
  resolveRunnerJwtSecret,
  signJobSyncToken,
  signSandboxRunnerToken,
  type AuthenticatedSession,
} from '../auth/index.js'
import { getWebRuntime } from '../runtime.js'
import {
  createSandboxProviderFromEnv,
  SandboxProviderUnavailableError,
  type SandboxProvider,
} from 'difflab-sandbox/provider'
import {
  resolveSandboxBackendMode,
  SandboxApiBackendClient,
  type ConnectExecutionJobView,
} from '../sandbox/index.js'
import { DbDispatchQueueProvider, type DispatchQueueProvider } from './queue.js'
import { SandboxForbiddenError } from './service.js'
import { buildSandboxInstanceName, mergeWorkstationMiseToml } from 'difflab-sandbox/workstation'

// Constants -------------------------------------------------------------------
const RUNNER_WS_HUB_SYMBOL = Symbol.for('difflab.sandboxRunnerWsHub')
const DEFAULT_FLOWS_SESSION = 'difflab-flows'

// Types -----------------------------------------------------------------------
/** Error thrown when a runner acts on a job with a stale or mismatched lease token (HTTP 409). */
export class JobLeaseConflictError extends Error {
  constructor(message = 'Job lease expired or was reassigned to another runner') {
    super(message)
    this.name = 'JobLeaseConflictError'
  }
}

/** Optional live WebSocket wake hook implemented by `SandboxRunnerWsHub`. */
export type RunnerWsNotifier = {
  notifyNewJob(job: FlowDispatchJob): void
}

/** Routing explanation returned alongside a newly enqueued flow dispatch job. */
export type DispatchRoutingDecision = {
  readonly target: DispatchAssignedTarget
  readonly reason:
    | 'local_online'
    | 'local_offline'
    | 'local_at_capacity'
    | 'forced_local'
    | 'forced_remote'
    | 'queued_waiting_for_local_runner'
  readonly runnerId?: string
  readonly sandboxId?: string
  readonly sandboxSessionId?: string
}

/** Input payload for `POST /api/sandboxes/dispatch`. */
export type DispatchFlowInput = {
  readonly orgSlug?: string
  readonly workspaceKey: string
  readonly flowName: string
  readonly prompt?: string | null
  readonly command?: string | null
  readonly repoUrl?: string | null
  readonly repoSlug?: string | null
  readonly branchName?: string | null
  readonly targetUserId?: string | null
  readonly sourceKind?: DispatchSourceKind
  readonly externalRef?: string | null
  readonly parentFlowRunId?: string | null
  readonly executorType?: ExecutorType
  readonly executorId?: string | null
  readonly attributedUserId?: string | null
  readonly externalAuthorRef?: string | null
  readonly executionTarget?: DispatchExecutionTarget
  readonly muxBackend?: MuxBackend | null
  readonly idempotencyKey?: string | null
  readonly dedupeKey?: string | null
  readonly requestId?: string | null
  readonly jobKind?: 'sandbox_flow' | 'ci_job'
}

/** Result returned by `SandboxRunnerService.dispatch`. */
export type DispatchFlowResult = {
  readonly job: FlowDispatchJob
  readonly routing: DispatchRoutingDecision
}

/** Claimed job result including optional per-job `syncToken` for remote runners. */
export type RunnerClaimResult = ClaimedFlowDispatchJob & {
  readonly syncToken?: string
}

/** Machine card data pairing a developer machine or remote sandbox with its nested running flows. */
export type ActiveMachineOverview = {
  readonly kind: 'workstation' | 'sandbox'
  readonly id: string
  readonly displayName: string
  readonly ownerLabel: string | null
  readonly status: string
  readonly runnerId: string | null
  readonly sandboxId: string | null
  readonly environment?: 'local' | 'remote' | null
  readonly runtimeKind?: 'host' | 'docker' | 'k8s-job' | 'agent-sandbox' | null
  readonly providerKind: string | null
  readonly muxBackend: MuxBackend | null
  readonly muxSession: string | null
  readonly defaultHarness: string | null
  readonly activeJobs: number
  readonly maxConcurrency: number
  readonly lastHeartbeatAt: string | null
  readonly runningFlows: FlowDispatchJob[]
}

/** Overview payload returned by `GET /api/sandboxes/overview`. */
export type SandboxesOverview = {
  readonly organizationId: string
  readonly organizationSlug: string
  readonly connectedWorkstations: ActiveMachineOverview[]
  readonly activeSandboxes: ActiveMachineOverview[]
  readonly unassignedJobs: FlowDispatchJob[]
  readonly activeJobs: FlowDispatchJob[]
  readonly policy: SandboxPolicy
  readonly workstation: WorkstationConfig | null
}

/** Input for updating org-level sandbox configuration and runner policies. */
export type UpdateSandboxPolicyInput = {
  readonly miseToml: string
  readonly fnoxToml?: string | null
  readonly harnessConfigJson?: string | null
  readonly presenceLeaseMs?: number
  readonly localJobLeaseMs?: number
  readonly remoteJobLeaseMs?: number
  readonly localInterruptionPolicy?: SandboxLocalInterruptionPolicy
}

/** Default TTL after which an idle offline local runner is hidden from the Active tab (15 minutes). */
export const DEFAULT_STALE_OFFLINE_RUNNER_TTL_MS = 15 * 60 * 1000

/** Default timeout for live provider status reconciliation inside `getOverview()` (3 seconds). */
export const DEFAULT_PROVIDER_STATUS_TIMEOUT_MS = 3_000

/** Injectable dependencies for `SandboxRunnerService`. */
export type SandboxRunnerServiceOptions = {
  readonly db?: DifflabDb
  readonly queue?: DispatchQueueProvider
  readonly provider?: SandboxProvider | null
  readonly notifier?: RunnerWsNotifier | null
  readonly jwtSecret?: string
  readonly apiUrl?: string
  readonly wsUrl?: string
  readonly staleOfflineRunnerTtlMs?: number
  readonly providerStatusTimeoutMs?: number
  readonly connectClient?: SandboxApiBackendClient
  readonly env?: NodeJS.ProcessEnv
  readonly logger?: ILogLayer
}

// API -------------------------------------------------------------------------
/** Register the global in-process `RunnerWsNotifier` shared between `server.ts` and SvelteKit routes. */
export function registerGlobalRunnerWsNotifier(notifier: RunnerWsNotifier | null): void {
  const host = globalThis as Record<PropertyKey, unknown>
  host[RUNNER_WS_HUB_SYMBOL] = notifier
}

/** Read the currently registered global `RunnerWsNotifier`, if any. */
export function getGlobalRunnerWsNotifier(): RunnerWsNotifier | null {
  const host = globalThis as Record<PropertyKey, unknown>
  return (host[RUNNER_WS_HUB_SYMBOL] as RunnerWsNotifier | null | undefined) ?? null
}

/** Control-plane service coordinating local-first dispatch, runner presence, leases, and org overview. */
export class SandboxRunnerService {
  private readonly injectedDb?: DifflabDb
  private readonly injectedQueue?: DispatchQueueProvider
  private readonly injectedProvider?: SandboxProvider | null
  private readonly injectedNotifier?: RunnerWsNotifier | null
  private readonly injectedJwtSecret?: string
  private readonly apiUrl?: string
  private readonly wsUrl?: string
  private readonly staleOfflineRunnerTtlMs: number
  private readonly providerStatusTimeoutMs: number
  private readonly injectedConnectClient?: SandboxApiBackendClient
  private readonly env: NodeJS.ProcessEnv
  private readonly logger: ILogLayer

  constructor(options: SandboxRunnerServiceOptions = {}) {
    this.injectedDb = options.db
    this.injectedQueue = options.queue
    this.injectedProvider = options.provider
    this.injectedNotifier = options.notifier
    this.injectedJwtSecret = options.jwtSecret
    this.apiUrl = options.apiUrl
    this.wsUrl = options.wsUrl
    this.staleOfflineRunnerTtlMs =
      options.staleOfflineRunnerTtlMs ?? DEFAULT_STALE_OFFLINE_RUNNER_TTL_MS
    this.providerStatusTimeoutMs =
      options.providerStatusTimeoutMs ?? DEFAULT_PROVIDER_STATUS_TIMEOUT_MS
    this.injectedConnectClient = options.connectClient
    this.env = options.env ?? process.env
    this.logger =
      options.logger ?? createAppLogger(['difflab', 'web', 'api', 'sandboxes', 'runners'])
  }

  /** Enqueue a flow job using local-first routing with automatic remote fallback when configured. */
  async dispatch(
    session: AuthenticatedSession,
    input: DispatchFlowInput,
  ): Promise<DispatchFlowResult> {
    const db = await this.getDb()
    const org = await this.resolveTargetOrganization(db, session, input.orgSlug)

    if (resolveSandboxBackendMode(this.env) === 'connectrpc' && db.dialect === 'postgres') {
      return await this.dispatchViaConnectRpc(db, org, session, input)
    }

    const queue = this.getQueue(db)
    const nowIso = new Date().toISOString()

    await queue.sweepExpiredLeases(nowIso, { organizationId: org.id })

    const executionTarget: DispatchExecutionTarget = input.executionTarget ?? 'auto'
    const targetUserId = input.targetUserId?.trim() || session.userId || 'local'
    const requestedByUserId = session.userId || 'local'

    const workspace = await this.findWorkspace(db, org.id, input.workspaceKey, session.userId)
    const defaultRemote = workspace?.gitRemotes[0] ?? null
    const resolvedRepoUrl = input.repoUrl?.trim() || defaultRemote?.remoteUrl || null
    const resolvedRepoSlug = input.repoSlug?.trim() || defaultRemote?.slug || null
    const policy = await db.sandboxRunners.getPolicy(org.id)
    const workstation =
      org.id !== 'local' ? await db.sandboxes.getWorkstationConfig(org.id).catch(() => null) : null
    const workstationSha = workstation?.sha256 ?? policy?.sha256 ?? null

    const route = await this.resolveDispatchRoute({
      db,
      org,
      workspaceKey: input.workspaceKey,
      targetUserId,
      executionTarget,
      muxBackend: input.muxBackend ?? 'herdr',
      workstation,
      policy,
      nowIso,
    })
    const attribution = await this.resolveDispatchAttribution(
      db,
      org.id,
      input,
      targetUserId,
      requestedByUserId,
    )

    const job = await queue.enqueue({
      organizationId: org.id,
      workspaceId: workspace?.id ?? null,
      workspaceKey: input.workspaceKey.trim().toUpperCase(),
      targetUserId,
      requestedByUserId,
      parentFlowRunId: attribution.parentFlowRunId,
      executorType: attribution.executorType,
      executorId: attribution.executorId,
      attributedUserId: attribution.attributedUserId,
      externalAuthorRef: input.externalAuthorRef ?? null,
      repoUrl: resolvedRepoUrl,
      repoSlug: resolvedRepoSlug,
      branchName: input.branchName?.trim() || null,
      flowName: input.flowName.trim(),
      prompt: input.prompt ?? null,
      command: input.command ?? null,
      sourceKind: input.sourceKind ?? 'cli',
      externalRef: input.externalRef ?? null,
      executionTarget,
      assignedTarget: route.assignedTarget,
      targetSandboxId: route.targetSandboxId,
      workstationConfigSha256: workstationSha,
      muxBackend: input.muxBackend ?? null,
      nowIso,
    })

    this.getNotifier()?.notifyNewJob(job)

    this.logger
      .withMetadata({
        job_id: job.id,
        organization_id: org.id,
        assigned_target: route.assignedTarget,
        routing_reason: route.routingReason,
        flow_name: job.flowName,
      })
      .info('Dispatched flow job')

    return {
      job,
      routing: {
        target: route.assignedTarget,
        reason: route.routingReason,
        ...(route.selectedRunnerId ? { runnerId: route.selectedRunnerId } : {}),
        ...(route.routedSandboxId ? { sandboxId: route.routedSandboxId } : {}),
      },
    }
  }

  /** Inspect a single dispatch job by ID (with organization access check). */
  async getJob(session: AuthenticatedSession, jobId: string): Promise<FlowDispatchJob> {
    const db = await this.getDb()
    if (resolveSandboxBackendMode(this.env) === 'connectrpc') {
      const org = await this.resolveTargetOrganization(db, session)
      try {
        const rpcJob = await this.getConnectClient().getJob(org.id, jobId)
        return mapConnectJobToDispatchJob(rpcJob)
      } catch {
        // Fall through to legacy table lookup if job was created before switch.
      }
    }
    const job = await db.sandboxRunners.getJobById(jobId)
    if (!job) {
      throw new WorkspaceNotFoundError(`Dispatch job not found: ${jobId}`)
    }
    await this.assertOrgAccess(db, session, job.organizationId)
    return job
  }

  /** Cancel an in-flight or queued execution job (ConnectRPC mode or legacy queue). */
  async cancelJob(
    session: AuthenticatedSession,
    jobId: string,
    reason?: string,
  ): Promise<{ readonly job: FlowDispatchJob; readonly canceled: boolean }> {
    const db = await this.getDb()
    const org = await this.resolveTargetOrganization(db, session)
    if (resolveSandboxBackendMode(this.env) === 'connectrpc') {
      const res = await this.getConnectClient().cancelJob(org.id, jobId, reason)
      return { job: mapConnectJobToDispatchJob(res.job), canceled: res.canceled }
    }
    const existing = await this.getJob(session, jobId)
    return { job: existing, canceled: false }
  }

  /** Requeue an interrupted or failed dispatch job (optionally moving it to remote). */
  async retryJob(
    session: AuthenticatedSession,
    jobId: string,
    options: { assignedTarget?: DispatchAssignedTarget } = {},
  ): Promise<FlowDispatchJob> {
    const db = await this.getDb()
    const queue = this.getQueue(db)
    const existing = await this.getJob(session, jobId)
    if (existing.status !== 'interrupted' && existing.status !== 'failed') {
      throw new WorkspaceValidationError(
        `Only interrupted or failed jobs can be retried (current status: ${existing.status})`,
      )
    }
    const retried = await queue.retryJob(existing.id, existing.organizationId, {
      assignedTarget: options.assignedTarget,
    })
    if (!retried) {
      throw new WorkspaceNotFoundError(`Dispatch job not found: ${jobId}`)
    }
    if (retried.assignedTarget === 'remote') {
      const onlineRemote = await this.findAvailableRemoteRunner(
        db,
        retried.organizationId,
        new Date().toISOString(),
      )
      if (!onlineRemote && this.resolveOptionalProvider()) {
        const org = await this.resolveOrgSummaryById(db, retried.organizationId)
        const policy = await db.sandboxRunners.getPolicy(org.id)
        const workstation =
          org.id !== 'local'
            ? await db.sandboxes.getWorkstationConfig(org.id).catch(() => null)
            : null
        await this.prepareRemoteCompute({
          db,
          org,
          workspaceKey: retried.workspaceKey,
          userId: retried.targetUserId,
          muxBackend: retried.muxBackend ?? 'herdr',
          workstation,
          policy,
          nowIso: new Date().toISOString(),
        })
      }
    }
    this.getNotifier()?.notifyNewJob(retried)
    return retried
  }

  /** Register or refresh a local or remote sandbox runner daemon. */
  async registerRunner(
    session: AuthenticatedSession,
    input: {
      readonly orgSlug?: string
      readonly environment: SandboxRunnerEnvironment
      readonly runnerKey: string
      readonly displayName: string
      readonly sandboxId?: string | null
      readonly muxBackend: MuxBackend
      readonly muxSession?: string
      readonly defaultHarness?: string | null
      readonly maxConcurrency: number
      readonly workstationConfigSha256?: string | null
    },
  ): Promise<{
    runner: SandboxRunner
    heartbeatIntervalMs: number
    presenceLeaseTtlMs: number
    jobLeaseTtlMs: number
    maxSocketLifetimeMs: number
  }> {
    if (input.maxConcurrency < 1) {
      throw new WorkspaceValidationError('maxConcurrency must be >= 1')
    }
    const db = await this.getDb()
    let orgId: string
    let userId: string | null =
      session.userId ?? (session.organizationId === 'local' ? 'local' : null)
    let sandboxId: string | null = input.sandboxId ?? null

    if (session.runnerScope) {
      if (input.environment !== 'remote') {
        throw new SandboxForbiddenError('Sandbox runner tokens may only register remote runners')
      }
      orgId = session.runnerScope.organizationId
      sandboxId = session.runnerScope.sandboxId
      userId = session.runnerScope.userId
    } else {
      const org = await this.resolveTargetOrganization(db, session, input.orgSlug)
      orgId = org.id
      if (input.environment === 'local' && !userId) {
        userId = 'local'
      }
    }

    const policy = await db.sandboxRunners.getPolicy(orgId)
    const presenceLeaseTtlMs = policy?.presenceLeaseMs ?? DEFAULT_RUNNER_PRESENCE_LEASE_MS
    const jobLeaseTtlMs =
      input.environment === 'local'
        ? (policy?.localJobLeaseMs ?? DEFAULT_LOCAL_JOB_LEASE_MS)
        : (policy?.remoteJobLeaseMs ?? DEFAULT_REMOTE_JOB_LEASE_MS)

    const runner = await db.sandboxRunners.registerRunner({
      organizationId: orgId,
      userId,
      sandboxId,
      environment: input.environment,
      runnerKey: input.runnerKey,
      displayName: input.displayName,
      muxBackend: input.muxBackend,
      muxSession: input.muxSession ?? DEFAULT_FLOWS_SESSION,
      defaultHarness: input.defaultHarness ?? null,
      maxConcurrency: input.maxConcurrency,
      workstationConfigSha256: input.workstationConfigSha256 ?? null,
      presenceLeaseMs: presenceLeaseTtlMs,
    })

    if (input.environment === 'remote') {
      const promoted = sandboxId
        ? await db.sandboxes.updateSandboxStatus(sandboxId, 'ready').catch(() => null)
        : null
      if (!promoted && orgId !== 'local') {
        const orgSandbox = await db.sandboxes.findOrgSandbox(orgId).catch(() => null)
        if (orgSandbox && matchesRemoteRunnerToSandbox(orgSandbox, runner)) {
          await db.sandboxes.updateSandboxStatus(orgSandbox.id, 'ready').catch(() => null)
        }
      }
    }

    return {
      runner,
      heartbeatIntervalMs: 15_000,
      presenceLeaseTtlMs,
      jobLeaseTtlMs,
      maxSocketLifetimeMs: 50 * 60 * 1000,
    }
  }

  /** Refresh runner presence and reported concurrency. */
  async heartbeatRunner(
    session: AuthenticatedSession,
    runnerId: string,
    input: {
      readonly activeJobs?: number
      readonly status?: SandboxRunnerStatus
      readonly workstationConfigSha256?: string | null
    },
  ): Promise<SandboxRunner> {
    const db = await this.getDb()
    const runner = await this.requireOwnedRunner(db, session, runnerId)
    const updated = await db.sandboxRunners.heartbeatRunner({
      runnerId: runner.id,
      activeJobs: input.activeJobs,
      status: input.status,
      workstationConfigSha256: input.workstationConfigSha256,
    })
    if (!updated) {
      throw new WorkspaceNotFoundError(`Sandbox runner not found: ${runnerId}`)
    }
    return updated
  }

  /** Atomically claim the next eligible job for `runnerId` (issuing per-job `syncToken` for remote runners). */
  async claimNextJob(
    session: AuthenticatedSession,
    runnerId: string,
  ): Promise<RunnerClaimResult | null> {
    const db = await this.getDb()
    const queue = this.getQueue(db)
    const runner = await this.requireOwnedRunner(db, session, runnerId)
    const nowIso = new Date().toISOString()

    await queue.sweepExpiredLeases(nowIso, { organizationId: runner.organizationId })
    const claimed = await queue.claimNext({ runnerId: runner.id, nowIso })
    if (!claimed) return null

    let syncToken: string | undefined
    if (runner.environment === 'remote') {
      const signed = await signJobSyncToken(
        {
          organizationId: claimed.job.organizationId,
          userId: claimed.job.targetUserId,
          workspaceKey: claimed.job.workspaceKey,
          jobId: claimed.job.id,
        },
        this.resolveJwtSecret(),
      )
      syncToken = signed.token
    }

    return {
      ...claimed,
      ...(syncToken ? { syncToken } : {}),
    }
  }

  /** Record that a runner started executing a claimed job. */
  async markJobStarted(
    session: AuthenticatedSession,
    jobId: string,
    input: {
      readonly leaseToken: string
      readonly muxBackend?: MuxBackend | null
      readonly muxSession?: string | null
      readonly muxWindow?: string | null
      readonly harnessKind?: string | null
      readonly conversationId?: string | null
      readonly sandboxSessionId?: string | null
    },
  ): Promise<FlowDispatchJob> {
    const db = await this.getDb()
    const queue = this.getQueue(db)
    const existing = await this.requireJobRunnerAccess(db, session, jobId)
    const updated = await queue.markStarted({
      jobId: existing.id,
      leaseToken: input.leaseToken,
      muxBackend: input.muxBackend,
      muxSession: input.muxSession,
      muxWindow: input.muxWindow,
      harnessKind: input.harnessKind,
      conversationId: input.conversationId,
      sandboxSessionId: input.sandboxSessionId,
    })
    if (!updated) {
      throw new JobLeaseConflictError()
    }
    return updated
  }

  /** Renew a running job's lease token and issue a fresh per-job `syncToken` for remote runners. */
  async renewJobLease(
    session: AuthenticatedSession,
    jobId: string,
    input: {
      readonly leaseToken: string
      readonly conversationId?: string | null
      readonly muxWindow?: string | null
    },
  ): Promise<{ leaseExpiresAt: string; syncToken?: string }> {
    const db = await this.getDb()
    const queue = this.getQueue(db)
    const existing = await this.requireJobRunnerAccess(db, session, jobId)
    const renewed = await queue.renewLease({
      jobId: existing.id,
      leaseToken: input.leaseToken,
      conversationId: input.conversationId,
      muxWindow: input.muxWindow,
    })
    if (!renewed) {
      throw new JobLeaseConflictError()
    }
    let syncToken: string | undefined
    if (existing.assignedTarget === 'remote') {
      const signed = await signJobSyncToken(
        {
          organizationId: existing.organizationId,
          userId: existing.targetUserId,
          workspaceKey: existing.workspaceKey,
          jobId: existing.id,
        },
        this.resolveJwtSecret(),
      )
      syncToken = signed.token
    }
    return { ...renewed, ...(syncToken ? { syncToken } : {}) }
  }

  /** Mark a running job completed under an active lease token. */
  async markJobCompleted(
    session: AuthenticatedSession,
    jobId: string,
    input: {
      readonly leaseToken: string
      readonly resultFlowPath?: string | null
      readonly conversationId?: string | null
      readonly tokensInput?: number
      readonly tokensOutput?: number
      readonly tokensCached?: number
      readonly costUsdMicros?: number
      readonly modelUsage?: ReadonlyArray<{
        readonly harness: string
        readonly model: string
        readonly tokensInput: number
        readonly tokensOutput: number
        readonly tokensCached?: number
        readonly costUsdMicros?: number
        readonly turns?: number
      }>
    },
  ): Promise<FlowDispatchJob> {
    const db = await this.getDb()
    const queue = this.getQueue(db)
    const existing = await this.requireJobRunnerAccess(db, session, jobId)
    const completed = await queue.markCompleted({
      jobId: existing.id,
      leaseToken: input.leaseToken,
      resultFlowPath: input.resultFlowPath,
      conversationId: input.conversationId,
    })
    if (!completed) {
      throw new JobLeaseConflictError()
    }
    await this.recordDispatchedFlowRunMetric(db, completed, 'succeeded', {
      tokensInput: input.tokensInput,
      tokensOutput: input.tokensOutput,
      tokensCached: input.tokensCached,
      costUsdMicros: input.costUsdMicros,
      modelUsage: input.modelUsage,
    })
    return completed
  }

  /** Mark a running job failed under an active lease token. */
  async markJobFailed(
    session: AuthenticatedSession,
    jobId: string,
    input: {
      readonly leaseToken: string
      readonly errorMessage: string
    },
  ): Promise<FlowDispatchJob> {
    const db = await this.getDb()
    const queue = this.getQueue(db)
    const existing = await this.requireJobRunnerAccess(db, session, jobId)
    const failed = await queue.markFailed({
      jobId: existing.id,
      leaseToken: input.leaseToken,
      errorMessage: input.errorMessage,
    })
    if (!failed) {
      throw new JobLeaseConflictError()
    }
    await this.recordDispatchedFlowRunMetric(db, failed, 'failed')
    return failed
  }

  private async recordDispatchedFlowRunMetric(
    db: DifflabDb,
    job: FlowDispatchJob,
    status: 'succeeded' | 'failed',
    usage?: {
      readonly tokensInput?: number
      readonly tokensOutput?: number
      readonly tokensCached?: number
      readonly costUsdMicros?: number
      readonly modelUsage?: ReadonlyArray<{
        readonly harness: string
        readonly model: string
        readonly tokensInput: number
        readonly tokensOutput: number
        readonly tokensCached?: number
        readonly costUsdMicros?: number
        readonly turns?: number
      }>
    },
  ): Promise<void> {
    const startedAt = job.startedAt ?? job.createdAt
    const endedAt = job.completedAt ?? new Date().toISOString()
    const startedMs = Date.parse(startedAt)
    const endedMs = Date.parse(endedAt)
    const durationMs =
      Number.isFinite(startedMs) && Number.isFinite(endedMs) ? Math.max(0, endedMs - startedMs) : 0

    const contributors: AttributionPayload['contributors'] = [
      {
        type: job.executorType,
        ...(job.executorType === 'bot'
          ? { principalId: job.executorId }
          : { userId: job.executorId }),
        roles: ['executor'],
        share: 1,
      },
    ]
    if (job.executorType === 'bot' && job.attributedUserId) {
      contributors.push({
        type: 'human',
        userId: job.attributedUserId,
        roles: ['requester'],
        share: 0,
      })
    }

    const evidence = [
      `dispatch:source=${job.sourceKind}`,
      `runner:env=${job.assignedTarget}`,
      ...(job.externalAuthorRef ? [`external_author:${job.externalAuthorRef}`] : []),
      ...(job.harnessKind ? [`harness:${job.harnessKind}`] : []),
      ...(job.conversationId ? [`conversation:${job.conversationId}`] : []),
    ]

    const externalPrRef = job.externalRef && job.externalRef.includes('#') ? job.externalRef : null
    const externalIssueRef =
      job.externalRef && !job.externalRef.includes('#') && !job.externalRef.startsWith('flow:')
        ? job.externalRef
        : null

    const resolvedUsage = await this.resolveUsageCosts(db, usage)

    try {
      await db.metrics.recordFlowRuns(job.organizationId, [
        {
          id: job.flowRunId,
          workspaceId: job.workspaceId,
          workspaceKey: job.workspaceKey,
          repoSlug: job.repoSlug,
          executorType: job.executorType,
          executorId: job.executorId,
          attributedUserId: job.attributedUserId,
          externalAuthorRef: job.externalAuthorRef,
          humanContribution: job.executorType === 'bot' ? 'autonomous' : 'human_led',
          attributionJson: { contributors, evidence },
          parentFlowRunId: job.parentFlowRunId,
          flowName: job.flowName,
          status,
          externalPrRef,
          externalIssueRef,
          durationMs,
          ...(resolvedUsage.tokensInput !== undefined
            ? { tokensInput: resolvedUsage.tokensInput }
            : {}),
          ...(resolvedUsage.tokensOutput !== undefined
            ? { tokensOutput: resolvedUsage.tokensOutput }
            : {}),
          ...(resolvedUsage.tokensCached !== undefined
            ? { tokensCached: resolvedUsage.tokensCached }
            : {}),
          ...(resolvedUsage.costUsdMicros !== undefined
            ? { costUsdMicros: resolvedUsage.costUsdMicros }
            : {}),
          ...(resolvedUsage.modelUsage.length > 0 ? { modelUsage: resolvedUsage.modelUsage } : {}),
          startedAt,
          endedAt,
        },
      ])
    } catch (error) {
      this.logger
        .withMetadata({
          job_id: job.id,
          flow_run_id: job.flowRunId,
          error: error instanceof Error ? error.message : String(error),
        })
        .warn('Failed to record flow_runs attribution metric for dispatched job')
    }
  }

  private async resolveUsageCosts(
    db: DifflabDb,
    usage?: {
      readonly tokensInput?: number
      readonly tokensOutput?: number
      readonly tokensCached?: number
      readonly costUsdMicros?: number
      readonly modelUsage?: ReadonlyArray<{
        readonly harness: string
        readonly model: string
        readonly tokensInput: number
        readonly tokensOutput: number
        readonly tokensCached?: number
        readonly costUsdMicros?: number
        readonly turns?: number
      }>
    },
  ): Promise<{
    readonly tokensInput?: number
    readonly tokensOutput?: number
    readonly tokensCached?: number
    readonly costUsdMicros?: number
    readonly modelUsage: Array<{
      readonly harness: string
      readonly model: string
      readonly tokensInput: number
      readonly tokensOutput: number
      readonly tokensCached: number
      readonly costUsdMicros: number
      readonly calls: number
    }>
  }> {
    if (!usage) return { modelUsage: [] }
    const enriched: Array<{
      readonly harness: string
      readonly model: string
      readonly tokensInput: number
      readonly tokensOutput: number
      readonly tokensCached: number
      readonly costUsdMicros: number
      readonly calls: number
    }> = []
    for (const row of usage.modelUsage ?? []) {
      const normalizedModel = FlowRunModelUsageModel.shortModelName(row.model) || row.model
      const normalizedHarness = row.harness === 'claude' ? 'claude-code' : row.harness
      const cached = row.tokensCached ?? 0
      const estimated =
        row.costUsdMicros && row.costUsdMicros > 0
          ? row.costUsdMicros
          : ((await db.catalog
              .estimateModelCostUsdMicros({
                model: normalizedModel,
                tokensInput: row.tokensInput,
                tokensOutput: row.tokensOutput,
                tokensCached: cached,
              })
              .catch(() => null)) ?? 0)
      enriched.push({
        harness: normalizedHarness,
        model: normalizedModel,
        tokensInput: row.tokensInput,
        tokensOutput: row.tokensOutput,
        tokensCached: cached,
        costUsdMicros: estimated,
        calls: row.turns ?? 1,
      })
    }
    const tokensInput =
      enriched.length > 0 ? enriched.reduce((sum, r) => sum + r.tokensInput, 0) : usage.tokensInput
    const tokensOutput =
      enriched.length > 0
        ? enriched.reduce((sum, r) => sum + r.tokensOutput, 0)
        : usage.tokensOutput
    const tokensCached =
      enriched.length > 0
        ? enriched.reduce((sum, r) => sum + r.tokensCached, 0)
        : usage.tokensCached
    const costUsdMicros =
      enriched.length > 0
        ? enriched.reduce((sum, r) => sum + r.costUsdMicros, 0)
        : usage.costUsdMicros
    return { tokensInput, tokensOutput, tokensCached, costUsdMicros, modelUsage: enriched }
  }

  /** Mark a runner immediately offline on clean shutdown or WebSocket close. */
  async disconnectRunner(session: AuthenticatedSession, runnerId: string): Promise<SandboxRunner> {
    const db = await this.getDb()
    const runner = await this.requireOwnedRunner(db, session, runnerId)
    const updated = await db.sandboxRunners.disconnectRunner(runner.id)
    if (!updated) {
      throw new WorkspaceNotFoundError(`Sandbox runner not found: ${runnerId}`)
    }
    return updated
  }

  /** Permanently dismiss/remove an idle or offline sandbox runner registration. */
  async deleteRunner(
    session: AuthenticatedSession,
    runnerId: string,
  ): Promise<{ deleted: true; runnerId: string }> {
    if (session.runnerScope) {
      throw new SandboxForbiddenError('Sandbox runner tokens cannot delete runner registrations')
    }
    const db = await this.getDb()
    const runner = await this.requireOwnedRunner(db, session, runnerId)
    const nowIso = new Date().toISOString()
    const isLive = runner.status !== 'offline' && runner.leaseExpiresAt > nowIso
    if (isLive && runner.activeJobs > 0) {
      throw new WorkspaceValidationError(
        'Cannot dismiss a runner while flows are actively running on it',
      )
    }
    const deleted = await db.sandboxRunners.deleteRunner(runner.id)
    if (!deleted) {
      throw new WorkspaceNotFoundError(`Sandbox runner not found: ${runnerId}`)
    }
    return { deleted: true, runnerId: runner.id }
  }

  /** Mint a scoped `sandbox_runner` JWT for a remote sandbox (org admin or local developer). */
  async mintRunnerToken(
    session: AuthenticatedSession,
    input: { readonly orgSlug?: string; readonly sandboxId: string; readonly ttlSeconds?: number },
  ): Promise<{ token: string; expiresAt: string; sandboxId: string }> {
    if (session.runnerScope) {
      throw new SandboxForbiddenError('Sandbox runner tokens cannot mint new runner tokens')
    }
    const db = await this.getDb()
    const org = await this.resolveTargetOrganization(db, session, input.orgSlug, {
      requireAdmin: true,
    })
    if (resolveSandboxBackendMode(this.env) === 'connectrpc') {
      const signed = await this.getConnectClient().mintConnectRunnerToken({
        organizationId: org.id,
        environment: input.sandboxId === 'local' ? 'local' : 'remote',
        userId: input.sandboxId === 'local' ? session.userId : null,
        sandboxId: input.sandboxId,
        ttlSeconds: input.ttlSeconds,
      })
      return {
        token: signed.token,
        expiresAt: signed.expiresAt,
        sandboxId: input.sandboxId,
      }
    }
    const signed = await signSandboxRunnerToken(
      {
        organizationId: org.id,
        sandboxId: input.sandboxId,
        userId: session.userId,
        ttlSeconds: input.ttlSeconds,
      },
      this.resolveJwtSecret(),
    )
    return {
      token: signed.token,
      expiresAt: signed.expiresAt,
      sandboxId: input.sandboxId,
    }
  }

  /** List runners for an organization after sweeping expired leases. */
  async listRunners(session: AuthenticatedSession, orgSlug?: string): Promise<SandboxRunner[]> {
    if (session.runnerScope) {
      throw new SandboxForbiddenError('Sandbox runner tokens cannot list organization runners')
    }
    const db = await this.getDb()
    const queue = this.getQueue(db)
    const org = await this.resolveTargetOrganization(db, session, orgSlug)
    const nowIso = new Date().toISOString()
    await queue.sweepExpiredLeases(nowIso, { organizationId: org.id })
    return await db.sandboxRunners.listRunners(org.id, { nowIso })
  }

  /** Build the machine-grouped org overview powering `/<owner>/sandboxes` (`Active` and `Sandbox Config`). */
  async getOverview(session: AuthenticatedSession, orgSlug?: string): Promise<SandboxesOverview> {
    const db = await this.getDb()
    const org = await this.resolveTargetOrganization(db, session, orgSlug)

    if (resolveSandboxBackendMode(this.env) === 'connectrpc' && db.dialect === 'postgres') {
      return await this.getConnectRpcOverview(db, org)
    }

    const queue = this.getQueue(db)
    const nowIso = new Date().toISOString()
    await queue.sweepExpiredLeases(nowIso, { organizationId: org.id })

    const [runners, activeJobs, sandboxes, sessions, existingPolicy, workstation] =
      await Promise.all([
        db.sandboxRunners.listRunners(org.id, { nowIso }),
        db.sandboxRunners.listActiveJobs(org.id),
        db.sandboxes.listActiveSandboxes(org.id),
        db.sandboxes.listActiveSessions(org.id),
        db.sandboxRunners.getPolicy(org.id),
        org.id !== 'local'
          ? db.sandboxes.getWorkstationConfig(org.id).catch(() => null)
          : Promise.resolve(null),
      ])

    const policy: SandboxPolicy =
      existingPolicy ??
      (await db.sandboxRunners.upsertPolicy({
        organizationId: org.id,
        miseToml: workstation?.miseToml ?? '',
        fnoxToml: workstation?.fnoxToml ?? null,
        harnessConfigJson: workstation?.harnessConfigJson ?? null,
      }))

    const jobsByRunnerId = new Map<string, FlowDispatchJob[]>()
    const unassignedJobs: FlowDispatchJob[] = []
    for (const job of activeJobs) {
      if (job.runnerId && (job.status === 'claimed' || job.status === 'running')) {
        const list = jobsByRunnerId.get(job.runnerId) ?? []
        list.push(job)
        jobsByRunnerId.set(job.runnerId, list)
      } else {
        unassignedJobs.push(job)
      }
    }

    const reconciledSandboxes = await this.reconcileActiveSandboxes(
      db,
      sandboxes,
      runners,
      jobsByRunnerId,
    )

    const nowMs = Date.parse(nowIso)
    const connectedWorkstations = buildConnectedWorkstationsOverview(
      runners,
      jobsByRunnerId,
      nowMs,
      this.staleOfflineRunnerTtlMs,
    )
    const activeSandboxes = buildActiveSandboxesOverview(
      reconciledSandboxes,
      sessions,
      runners,
      jobsByRunnerId,
    )

    return {
      organizationId: org.id,
      organizationSlug: org.slug,
      connectedWorkstations,
      activeSandboxes,
      unassignedJobs,
      activeJobs,
      policy,
      workstation,
    }
  }

  /** Save organization sandbox configuration (`mise.toml`, remote harness defaults, lease/interruption policy). */
  async upsertOrgSandboxPolicy(
    session: AuthenticatedSession,
    orgSlug: string,
    input: UpdateSandboxPolicyInput,
  ): Promise<SandboxPolicy> {
    const validated = validateMiseToolsToml(input.miseToml)
    if (!validated.valid) {
      throw new WorkspaceValidationError(validated.error)
    }
    const serializedMise = serializeMiseTools(validated.tools)
    const db = await this.getDb()
    const org = await this.resolveTargetOrganization(db, session, orgSlug, { requireAdmin: true })
    const saved = await db.sandboxRunners.upsertPolicy({
      organizationId: org.id,
      miseToml: serializedMise,
      fnoxToml: input.fnoxToml,
      harnessConfigJson: input.harnessConfigJson,
      presenceLeaseMs: input.presenceLeaseMs,
      localJobLeaseMs: input.localJobLeaseMs,
      remoteJobLeaseMs: input.remoteJobLeaseMs,
      localInterruptionPolicy: input.localInterruptionPolicy,
      updatedByUserId: session.userId,
    })

    if (org.id !== 'local') {
      await db.sandboxes
        .upsertWorkstationConfig({
          organizationId: org.id,
          miseToml: serializedMise,
          fnoxToml: input.fnoxToml ?? null,
          harnessConfigJson: input.harnessConfigJson ?? null,
          runnerPolicyJson: JSON.stringify({
            presenceLeaseMs: saved.presenceLeaseMs,
            localJobLeaseMs: saved.localJobLeaseMs,
            remoteJobLeaseMs: saved.remoteJobLeaseMs,
            localInterruptionPolicy: saved.localInterruptionPolicy,
          }),
          updatedByUserId: session.userId,
        })
        .catch(() => undefined)
    }
    return saved
  }

  // Helpers -------------------------------------------------------------------
  private async getDb(): Promise<DifflabDb> {
    return this.injectedDb ?? (await getWebRuntime().getDb())
  }

  private getQueue(db: DifflabDb): DispatchQueueProvider {
    return this.injectedQueue ?? new DbDispatchQueueProvider(db)
  }

  private getNotifier(): RunnerWsNotifier | null {
    return this.injectedNotifier !== undefined ? this.injectedNotifier : getGlobalRunnerWsNotifier()
  }

  private resolveJwtSecret(): string {
    return this.injectedJwtSecret ?? resolveRunnerJwtSecret()
  }

  private resolveOptionalProvider(): SandboxProvider | null {
    if (this.injectedProvider !== undefined) return this.injectedProvider
    return createSandboxProviderFromEnv()
  }

  private async resolveDispatchRoute(args: {
    db: DifflabDb
    org: { id: string; slug: string }
    workspaceKey: string
    targetUserId: string
    executionTarget: DispatchExecutionTarget
    muxBackend: MuxBackend
    workstation: WorkstationConfig | null
    policy: SandboxPolicy | null
    nowIso: string
  }): Promise<{
    assignedTarget: DispatchAssignedTarget
    routingReason: DispatchRoutingDecision['reason']
    selectedRunnerId?: string
    targetSandboxId: string | null
    routedSandboxId: string | null
  }> {
    if (args.executionTarget === 'local') {
      const localOnline = await this.findAvailableLocalRunner(
        args.db,
        args.org.id,
        args.targetUserId,
        args.nowIso,
      )
      return {
        assignedTarget: 'local',
        routingReason: 'forced_local',
        selectedRunnerId: localOnline?.id,
        targetSandboxId: null,
        routedSandboxId: null,
      }
    }
    if (args.executionTarget === 'remote') {
      const remoteResult = await this.prepareRemoteCompute({
        db: args.db,
        org: args.org,
        workspaceKey: args.workspaceKey,
        userId: args.targetUserId,
        muxBackend: args.muxBackend,
        workstation: args.workstation,
        policy: args.policy,
        nowIso: args.nowIso,
      })
      return {
        assignedTarget: 'remote',
        routingReason: 'forced_remote',
        selectedRunnerId: remoteResult.runnerId,
        targetSandboxId: null,
        routedSandboxId: remoteResult.sandboxId,
      }
    }

    const userLocalRunners = await args.db.sandboxRunners.listOnlineRunners(args.org.id, {
      environment: 'local',
      userId: args.targetUserId,
      nowIso: args.nowIso,
    })
    const freeLocal = userLocalRunners.find((r) => r.activeJobs < r.maxConcurrency)
    if (freeLocal) {
      return {
        assignedTarget: 'local',
        routingReason: 'local_online',
        selectedRunnerId: freeLocal.id,
        targetSandboxId: null,
        routedSandboxId: null,
      }
    }

    const routingReason: DispatchRoutingDecision['reason'] =
      userLocalRunners.length > 0 ? 'local_at_capacity' : 'local_offline'
    const onlineRemote = await this.findAvailableRemoteRunner(args.db, args.org.id, args.nowIso)
    if (onlineRemote) {
      return {
        assignedTarget: 'remote',
        routingReason,
        selectedRunnerId: onlineRemote.id,
        targetSandboxId: null,
        routedSandboxId: onlineRemote.sandboxId,
      }
    }
    if (this.resolveOptionalProvider()) {
      const woken = await this.prepareRemoteCompute({
        db: args.db,
        org: args.org,
        workspaceKey: args.workspaceKey,
        userId: args.targetUserId,
        muxBackend: args.muxBackend,
        workstation: args.workstation,
        policy: args.policy,
        nowIso: args.nowIso,
      })
      return {
        assignedTarget: 'remote',
        routingReason,
        targetSandboxId: null,
        routedSandboxId: woken.sandboxId,
      }
    }
    return {
      assignedTarget: 'local',
      routingReason: 'queued_waiting_for_local_runner',
      targetSandboxId: null,
      routedSandboxId: null,
    }
  }

  private async resolveDispatchAttribution(
    db: DifflabDb,
    orgId: string,
    input: DispatchFlowInput,
    targetUserId: string,
    requestedByUserId: string,
  ): Promise<{
    executorType: ExecutorType
    executorId: string
    attributedUserId: string | null
    parentFlowRunId: string | null
  }> {
    const executorType: ExecutorType = input.executorType ?? 'bot'
    let executorId = input.executorId?.trim() || ''
    if (!executorId) {
      if (executorType === 'bot') {
        executorId =
          db.dialect === 'postgres' && orgId !== 'local'
            ? (await db.attribution.ensureDefaultBot(orgId)).id
            : orgId === 'local'
              ? 'bot_local'
              : `bot_${orgId}`
      } else {
        executorId = requestedByUserId
      }
    }
    const attributedUserId =
      input.attributedUserId !== undefined
        ? input.attributedUserId
        : input.sourceKind === 'webhook'
          ? null
          : targetUserId
    const parentFlowRunId =
      input.parentFlowRunId?.trim() ||
      (input.externalRef?.startsWith('flow:') ? input.externalRef.slice('flow:'.length) : null)
    return { executorType, executorId, attributedUserId, parentFlowRunId }
  }

  private async findAvailableLocalRunner(
    db: DifflabDb,
    orgId: string,
    userId: string,
    nowIso: string,
  ): Promise<SandboxRunner | null> {
    const runners = await db.sandboxRunners.listOnlineRunners(orgId, {
      environment: 'local',
      userId,
      nowIso,
    })
    return runners.find((r) => r.activeJobs < r.maxConcurrency) ?? null
  }

  private async findAvailableRemoteRunner(
    db: DifflabDb,
    orgId: string,
    nowIso: string,
  ): Promise<SandboxRunner | null> {
    const runners = await db.sandboxRunners.listOnlineRunners(orgId, {
      environment: 'remote',
      nowIso,
    })
    return runners.find((r) => r.activeJobs < r.maxConcurrency) ?? null
  }

  private async prepareRemoteCompute(args: {
    db: DifflabDb
    org: { id: string; slug: string }
    workspaceKey: string
    userId: string
    muxBackend: MuxBackend
    workstation: WorkstationConfig | null
    policy: SandboxPolicy | null
    nowIso: string
  }): Promise<{ runnerId?: string; sandboxId: string | null }> {
    const onlineRemote = await this.findAvailableRemoteRunner(args.db, args.org.id, args.nowIso)
    if (onlineRemote) {
      return { runnerId: onlineRemote.id, sandboxId: onlineRemote.sandboxId }
    }
    const provider = this.resolveOptionalProvider()
    if (!provider) {
      throw new SandboxProviderUnavailableError(
        'No online remote runner and no DIFFLAB_SANDBOX_PROVIDER configured',
      )
    }
    const instanceName = buildSandboxInstanceName(args.org.slug, args.userId)
    const miseToml = args.workstation?.miseToml ?? args.policy?.miseToml ?? ''
    const mergedMiseToml = mergeWorkstationMiseToml(miseToml, instanceName)
    const existingSandbox =
      args.org.id !== 'local'
        ? await args.db.sandboxes.findOrgSandbox(args.org.id).catch(() => null)
        : null
    const sandboxId = existingSandbox?.id ?? randomUUID()
    const runnerToken = await signSandboxRunnerToken(
      {
        organizationId: args.org.id,
        sandboxId,
        userId: null,
      },
      this.resolveJwtSecret(),
    )
    const apiUrl = this.apiUrl ?? process.env.DIFFLAB_PUBLIC_URL ?? process.env.DIFFLAB_API_URL
    const wsUrl =
      this.wsUrl ??
      process.env.DIFFLAB_RUNNER_WS_URL ??
      (apiUrl
        ? `${apiUrl.replace(/^http/, 'ws').replace(/\/+$/, '')}/api/sandboxes/runners/ws`
        : undefined)

    const acquired = await provider.acquire({
      orgId: args.org.id,
      orgSlug: args.org.slug,
      workspaceKey: args.workspaceKey,
      userId: args.userId,
      instanceName,
      mergedMiseToml,
      fnoxToml: args.workstation?.fnoxToml ?? args.policy?.fnoxToml ?? null,
      muxBackend: args.muxBackend,
      muxSession: DEFAULT_FLOWS_SESSION,
      runnerToken: runnerToken.token,
      apiUrl,
      wsUrl,
    })

    if (args.org.id !== 'local') {
      const saved = await args.db.sandboxes
        .upsertSandbox({
          id: sandboxId,
          organizationId: args.org.id,
          userId: null,
          providerKind: provider.kind,
          externalId: acquired.externalId,
          instanceName: acquired.instanceName,
          status: acquired.status,
          sshHost: acquired.sshHost ?? null,
          sshPort: acquired.sshPort ?? 22,
          sshUser: acquired.sshUser ?? 'openbase',
          hostPublicKey: acquired.hostPublicKey ?? null,
          miseConfigSha256: args.workstation?.sha256 ?? args.policy?.sha256 ?? null,
        })
        .catch(() => null)
      return { sandboxId: saved?.id ?? sandboxId }
    }
    return { sandboxId }
  }

  private async resolveTargetOrganization(
    db: DifflabDb,
    session: AuthenticatedSession,
    orgSlug?: string,
    options: { requireAdmin?: boolean } = {},
  ): Promise<{ id: string; slug: string }> {
    if (session.organizationId === 'local') {
      const localProfile = await db.localProfile.getLocalProfile().catch(() => null)
      return { id: 'local', slug: localProfile?.handle ?? orgSlug?.trim() ?? 'local' }
    }
    if (session.runnerScope) {
      if (options.requireAdmin) {
        throw new SandboxForbiddenError('Organization owner or admin role is required')
      }
      return {
        id: session.runnerScope.organizationId,
        slug: orgSlug ?? session.runnerScope.organizationId,
      }
    }
    const target = orgSlug?.trim() || session.organizationId
    const org =
      (await db.organizations.getOrganizationBySlug(target)) ??
      (await db.organizations.getOrganizationById(target))
    if (!org) {
      if (session.via === 'loopback') {
        return { id: 'local', slug: target }
      }
      throw new OrganizationNotFoundError(`Organization not found: ${target}`)
    }
    if (session.via === 'bearer') {
      if (session.organizationId !== org.id && session.organizationId !== org.slug) {
        throw new SandboxForbiddenError('Caller token is not authorized for target organization')
      }
      return { id: org.id, slug: org.slug }
    }
    if (!session.userId) {
      throw new SandboxForbiddenError('Authenticated user is required')
    }
    const role = await db.organizations.getMemberRole(org.id, session.userId)
    if (!role) {
      throw new SandboxForbiddenError('Caller is not a member of the target organization')
    }
    if (options.requireAdmin && role !== 'owner' && role !== 'admin') {
      throw new SandboxForbiddenError('Organization owner or admin role is required')
    }
    return { id: org.id, slug: org.slug }
  }

  private async resolveOrgSummaryById(
    db: DifflabDb,
    organizationId: string,
  ): Promise<{ id: string; slug: string }> {
    if (organizationId === 'local') return { id: 'local', slug: 'local' }
    const org = await db.organizations.getOrganizationById(organizationId)
    return { id: organizationId, slug: org?.slug ?? organizationId }
  }

  private async assertOrgAccess(
    db: DifflabDb,
    session: AuthenticatedSession,
    organizationId: string,
  ): Promise<void> {
    if (organizationId === 'local' && session.via === 'loopback') return
    if (session.runnerScope) {
      if (session.runnerScope.organizationId !== organizationId) {
        throw new SandboxForbiddenError('Runner token does not belong to target organization')
      }
      return
    }
    if (session.via === 'bearer') {
      if (session.organizationId !== organizationId) {
        throw new SandboxForbiddenError('Bearer token does not match target organization')
      }
      return
    }
    if (!session.userId) {
      throw new SandboxForbiddenError('Authenticated user is required')
    }
    const role = await db.organizations.getMemberRole(organizationId, session.userId)
    if (!role) {
      throw new SandboxForbiddenError('Caller is not a member of the target organization')
    }
  }

  private async findWorkspace(
    db: DifflabDb,
    organizationId: string,
    workspaceKey: string,
    userId: string | null,
  ) {
    const workspaces = await db.workspaces
      .listWorkspaces({ organizationId, userId: userId ?? null })
      .catch(() => [])
    return (
      workspaces.find((ws) => ws.key.toUpperCase() === workspaceKey.trim().toUpperCase()) ?? null
    )
  }

  private async requireOwnedRunner(
    db: DifflabDb,
    session: AuthenticatedSession,
    runnerId: string,
  ): Promise<SandboxRunner> {
    const runner = await db.sandboxRunners.getRunnerById(runnerId)
    if (!runner) {
      throw new WorkspaceNotFoundError(`Sandbox runner not found: ${runnerId}`)
    }
    await this.assertOrgAccess(db, session, runner.organizationId)
    if (session.runnerScope) {
      if (runner.environment !== 'remote') {
        throw new SandboxForbiddenError('Remote runner token cannot act on a local runner')
      }
      if (runner.sandboxId && runner.sandboxId !== session.runnerScope.sandboxId) {
        throw new SandboxForbiddenError('Remote runner token does not match sandbox ID')
      }
      return runner
    }
    if (
      runner.environment === 'local' &&
      session.via !== 'loopback' &&
      session.via !== 'bearer' &&
      runner.userId &&
      runner.userId !== session.userId
    ) {
      throw new SandboxForbiddenError('Cannot act on another developer local runner')
    }
    return runner
  }

  private async reconcileActiveSandboxes(
    db: DifflabDb,
    sandboxes: readonly Sandbox[],
    runners: readonly SandboxRunner[],
    jobsByRunnerId: ReadonlyMap<string, FlowDispatchJob[]>,
  ): Promise<Sandbox[]> {
    if (sandboxes.length === 0) return []
    const provider = this.resolveOptionalProvider()
    const remoteRunners = runners.filter((r) => r.environment === 'remote')
    return await Promise.all(
      sandboxes.map((sandbox) =>
        this.reconcileSingleSandbox(db, sandbox, remoteRunners, jobsByRunnerId, provider),
      ),
    )
  }

  private async reconcileSingleSandbox(
    db: DifflabDb,
    sandbox: Sandbox,
    remoteRunners: readonly SandboxRunner[],
    jobsByRunnerId: ReadonlyMap<string, FlowDispatchJob[]>,
    provider: SandboxProvider | null,
  ): Promise<Sandbox> {
    const matchingRunner = findMatchingRemoteRunner(sandbox, remoteRunners)
    const runningFlows = matchingRunner ? (jobsByRunnerId.get(matchingRunner.id) ?? []) : []

    if (
      matchingRunner?.status === 'online' &&
      (sandbox.status === 'provisioning' || sandbox.status === 'bootstrapping')
    ) {
      return (
        (await db.sandboxes.updateSandboxStatus(sandbox.id, 'ready').catch(() => null)) ?? {
          ...sandbox,
          status: 'ready',
        }
      )
    }

    if (
      !provider ||
      !sandbox.externalId ||
      runningFlows.length > 0 ||
      matchingRunner?.status === 'online' ||
      sandbox.status === 'stopped' ||
      sandbox.status === 'terminated'
    ) {
      return sandbox
    }

    try {
      const liveStatus = await probeProviderStatusWithTimeout(
        provider,
        sandbox.externalId,
        this.providerStatusTimeoutMs,
      )
      if (liveStatus === 'stopped') {
        return (
          (await db.sandboxes.updateSandboxStatus(sandbox.id, 'stopped').catch(() => null)) ?? {
            ...sandbox,
            status: 'stopped',
          }
        )
      }
      if (liveStatus === 'missing') {
        return (
          (await db.sandboxes.updateSandboxStatus(sandbox.id, 'terminated').catch(() => null)) ?? {
            ...sandbox,
            status: 'terminated',
          }
        )
      }
      return sandbox
    } catch (error) {
      this.logger
        .withMetadata({
          sandbox_id: sandbox.id,
          external_id: sandbox.externalId,
          error: error instanceof Error ? error.message : String(error),
        })
        .warn('Failed to reconcile live sandbox status with provider; keeping cached status')
      return sandbox
    }
  }

  private async requireJobRunnerAccess(
    db: DifflabDb,
    session: AuthenticatedSession,
    jobId: string,
  ): Promise<FlowDispatchJob> {
    const job = await db.sandboxRunners.getJobById(jobId)
    if (!job) {
      throw new WorkspaceNotFoundError(`Dispatch job not found: ${jobId}`)
    }
    await this.assertOrgAccess(db, session, job.organizationId)
    if (session.runnerScope && job.assignedTarget !== 'remote') {
      throw new SandboxForbiddenError('Remote runner token cannot act on a local dispatch job')
    }
    if (
      job.assignedTarget === 'local' &&
      session.via !== 'loopback' &&
      session.via !== 'bearer' &&
      job.targetUserId !== session.userId
    ) {
      throw new SandboxForbiddenError('Cannot update another developer local job')
    }
    return job
  }

  private getConnectClient(): SandboxApiBackendClient {
    return this.injectedConnectClient ?? new SandboxApiBackendClient({ env: this.env })
  }

  private async dispatchViaConnectRpc(
    db: DifflabDb,
    org: { id: string; slug: string },
    session: AuthenticatedSession,
    input: DispatchFlowInput,
  ): Promise<DispatchFlowResult> {
    const workspace = await this.findWorkspace(db, org.id, input.workspaceKey, session.userId)
    const defaultRemote = workspace?.gitRemotes[0] ?? null
    const resolvedRepoUrl = input.repoUrl?.trim() || defaultRemote?.remoteUrl || null
    const resolvedRepoSlug = input.repoSlug?.trim() || defaultRemote?.slug || null
    const targetUserId =
      input.targetUserId !== undefined ? input.targetUserId?.trim() || null : session.userId
    const executionTarget: DispatchExecutionTarget = input.executionTarget ?? 'auto'
    const flowRunId = randomUUID()
    const idempotencyKey = input.idempotencyKey?.trim() || randomUUID()

    const syncToken = (
      await signJobSyncToken(
        {
          organizationId: org.id,
          userId: targetUserId ?? session.userId ?? `bot_${org.id}`,
          workspaceKey: input.workspaceKey.trim().toUpperCase(),
          jobId: flowRunId,
          ttlSeconds: 3_600,
        },
        this.resolveJwtSecret(),
      )
    ).token

    const publicBase = (
      this.apiUrl ??
      this.env.DIFFLAB_PUBLIC_URL ??
      this.env.ORIGIN ??
      `http://127.0.0.1:${this.env.PORT ?? '8787'}`
    ).replace(/\/+$/, '')
    const callbackUrl = `${publicBase}/api/integrations/sandbox/callback`

    const res = await this.getConnectClient().dispatchJob({
      organizationId: org.id,
      workspaceId: workspace?.id ?? null,
      workspaceKey: input.workspaceKey.trim().toUpperCase(),
      flowRunId,
      parentFlowRunId: input.parentFlowRunId ?? null,
      targetUserId,
      requestedByUserId: session.userId ?? null,
      idempotencyKey,
      dedupeKey: input.dedupeKey ?? null,
      jobKind: input.jobKind ?? 'sandbox_flow',
      flowName: input.flowName.trim(),
      prompt: input.prompt ?? null,
      command: input.command ?? null,
      repoUrl: resolvedRepoUrl,
      repoSlug: resolvedRepoSlug,
      branchName: input.branchName?.trim() || null,
      sourceKind: input.sourceKind ?? 'web',
      externalRef: input.externalRef ?? null,
      targetEnvironment: executionTarget,
      syncToken,
      callbackUrl,
      requestId: input.requestId ?? null,
    })

    const mapped = mapConnectJobToDispatchJob(res.job)
    const assignedTarget: DispatchAssignedTarget =
      res.job.assignedEnvironment === 'local' ? 'local' : 'remote'
    return {
      job: mapped,
      routing: {
        target: assignedTarget,
        reason:
          executionTarget === 'remote'
            ? 'forced_remote'
            : executionTarget === 'local'
              ? 'forced_local'
              : assignedTarget === 'local'
                ? 'local_online'
                : 'local_offline',
        ...(res.job.runnerId ? { runnerId: res.job.runnerId } : {}),
        ...(res.job.sandboxId ? { sandboxId: res.job.sandboxId } : {}),
      },
    }
  }

  private async getConnectRpcOverview(
    db: DifflabDb,
    org: { id: string; slug: string },
  ): Promise<SandboxesOverview> {
    const client = this.getConnectClient()
    const [rpcRunners, rpcSandboxes, activeExecJobs, existingPolicy, workstation] =
      await Promise.all([
        client.listRunners(org.id, { includeOffline: true }).catch(() => []),
        client.listSandboxes(org.id, { includeTerminated: false }).catch(() => []),
        db.execution.listActiveJobs(org.id, 100).catch(() => []),
        db.sandboxRunners.getPolicy(org.id),
        org.id !== 'local'
          ? db.sandboxes.getWorkstationConfig(org.id).catch(() => null)
          : Promise.resolve(null),
      ])

    const policy: SandboxPolicy =
      existingPolicy ??
      (await db.sandboxRunners.upsertPolicy({
        organizationId: org.id,
        miseToml: workstation?.miseToml ?? '',
        fnoxToml: workstation?.fnoxToml ?? null,
        harnessConfigJson: workstation?.harnessConfigJson ?? null,
      }))

    const mappedJobs = activeExecJobs.map((job) =>
      mapConnectJobToDispatchJob({
        ...job,
        assignedEnvironment: job.assignedEnvironment,
        runtimeKind: job.runtimeKind,
      }),
    )
    const jobsByRunnerId = new Map<string, FlowDispatchJob[]>()
    const unassignedJobs: FlowDispatchJob[] = []
    for (const job of mappedJobs) {
      if (job.runnerId && (job.status === 'claimed' || job.status === 'running')) {
        const list = jobsByRunnerId.get(job.runnerId) ?? []
        list.push(job)
        jobsByRunnerId.set(job.runnerId, list)
      } else if (job.status === 'queued' || job.status === 'interrupted') {
        unassignedJobs.push(job)
      }
    }

    const connectedWorkstations: ActiveMachineOverview[] = rpcRunners
      .filter((r) => r.environment === 'local')
      .map((r) => ({
        kind: 'workstation',
        id: r.id,
        displayName: r.displayName,
        ownerLabel: r.userId,
        status: r.status,
        runnerId: r.id,
        sandboxId: null,
        environment: 'local',
        runtimeKind: r.runtimeKind,
        providerKind: r.runtimeKind,
        muxBackend: r.muxBackend === 'herdr' || r.muxBackend === 'tmux' ? r.muxBackend : null,
        muxSession: 'difflab-flows',
        defaultHarness: null,
        activeJobs: r.activeJobs,
        maxConcurrency: r.maxConcurrency,
        lastHeartbeatAt: r.lastHeartbeatAt,
        runningFlows: jobsByRunnerId.get(r.id) ?? [],
      }))

    const remoteRunnersBySandbox = new Map(
      rpcRunners
        .filter((r) => r.environment === 'remote' && r.sandboxId)
        .map((r) => [r.sandboxId!, r]),
    )
    const activeSandboxes: ActiveMachineOverview[] = rpcSandboxes.map((sb) => {
      const matchedRunner = remoteRunnersBySandbox.get(sb.id) ?? null
      return {
        kind: 'sandbox',
        id: sb.id,
        displayName: sb.externalRef,
        ownerLabel: null,
        status: sb.status,
        runnerId: matchedRunner?.id ?? null,
        sandboxId: sb.id,
        environment: sb.environment,
        runtimeKind: sb.runtimeKind,
        providerKind: sb.runtimeKind,
        muxBackend: null,
        muxSession: null,
        defaultHarness: null,
        activeJobs: matchedRunner?.activeJobs ?? 0,
        maxConcurrency: matchedRunner?.maxConcurrency ?? 1,
        lastHeartbeatAt: matchedRunner?.lastHeartbeatAt ?? sb.lastActiveAt,
        runningFlows: matchedRunner ? (jobsByRunnerId.get(matchedRunner.id) ?? []) : [],
      }
    })

    for (const r of rpcRunners.filter((item) => item.environment === 'remote')) {
      if (r.sandboxId && activeSandboxes.some((s) => s.sandboxId === r.sandboxId)) continue
      activeSandboxes.push({
        kind: 'sandbox',
        id: r.id,
        displayName: r.displayName,
        ownerLabel: null,
        status: r.status,
        runnerId: r.id,
        sandboxId: r.sandboxId,
        environment: 'remote',
        runtimeKind: r.runtimeKind,
        providerKind: r.runtimeKind,
        muxBackend: r.muxBackend === 'herdr' || r.muxBackend === 'tmux' ? r.muxBackend : null,
        muxSession: null,
        defaultHarness: null,
        activeJobs: r.activeJobs,
        maxConcurrency: r.maxConcurrency,
        lastHeartbeatAt: r.lastHeartbeatAt,
        runningFlows: jobsByRunnerId.get(r.id) ?? [],
      })
    }

    return {
      organizationId: org.id,
      organizationSlug: org.slug,
      connectedWorkstations,
      activeSandboxes,
      unassignedJobs,
      activeJobs: mappedJobs,
      policy,
      workstation,
    }
  }
}

function mapConnectJobToDispatchJob(job: ConnectExecutionJobView): FlowDispatchJob {
  const statusMap: Record<ConnectExecutionJobView['status'], FlowDispatchJob['status']> = {
    queued: 'queued',
    leased: 'claimed',
    running: 'running',
    completed: 'completed',
    failed: 'failed',
    canceled: 'canceled',
    interrupted: 'interrupted',
  }
  return {
    id: job.id,
    organizationId: job.organizationId,
    workspaceId: job.workspaceId,
    workspaceKey: job.workspaceKey,
    targetUserId: job.targetUserId ?? 'remote',
    requestedByUserId: job.requestedByUserId ?? 'system',
    flowRunId: job.flowRunId,
    parentFlowRunId: job.parentFlowRunId,
    executorType: 'bot',
    executorId: `bot_${job.organizationId}`,
    attributedUserId: job.targetUserId,
    externalAuthorRef: null,
    repoUrl: job.repoUrl,
    repoSlug: job.repoSlug,
    branchName: job.branchName,
    flowName: job.flowName,
    prompt: job.prompt,
    command: job.command,
    sourceKind:
      job.sourceKind === 'web' ||
      job.sourceKind === 'cli' ||
      job.sourceKind === 'webhook' ||
      job.sourceKind === 'ticket'
        ? job.sourceKind
        : 'web',
    externalRef: job.externalRef,
    executionTarget: job.assignedEnvironment === 'local' ? 'local' : 'remote',
    assignedTarget: job.assignedEnvironment === 'local' ? 'local' : 'remote',
    targetSandboxId: job.sandboxId,
    workstationConfigSha256: null,
    runnerId: job.runnerId,
    sandboxSessionId: null,
    muxBackend: null,
    muxSession: null,
    muxWindow: null,
    harnessKind: job.runtimeKind,
    conversationId: job.currentPhase,
    status: statusMap[job.status],
    leaseToken: null,
    leaseExpiresAt: null,
    attemptCount: 1,
    maxAttempts: 3,
    errorMessage: job.errorMessage,
    resultFlowPath: null,
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    completedAt: job.completedAt,
    updatedAt: job.updatedAt,
  }
}

// Helpers ---------------------------------------------------------------------
function buildConnectedWorkstationsOverview(
  runners: readonly SandboxRunner[],
  jobsByRunnerId: ReadonlyMap<string, FlowDispatchJob[]>,
  nowMs: number,
  staleOfflineTtlMs: number,
): ActiveMachineOverview[] {
  return runners
    .filter((r) => {
      if (r.environment !== 'local') return false
      const runningFlows = jobsByRunnerId.get(r.id) ?? []
      if (r.status !== 'offline' || runningFlows.length > 0) return true
      return isRecentlyOffline(r, nowMs, staleOfflineTtlMs)
    })
    .map((runner) => ({
      kind: 'workstation',
      id: runner.id,
      displayName: runner.displayName,
      ownerLabel: runner.userId,
      status: runner.status,
      runnerId: runner.id,
      sandboxId: null,
      providerKind: 'local',
      muxBackend: runner.muxBackend,
      muxSession: runner.muxSession,
      defaultHarness: runner.defaultHarness,
      activeJobs: runner.activeJobs,
      maxConcurrency: runner.maxConcurrency,
      lastHeartbeatAt: runner.lastHeartbeatAt,
      runningFlows: jobsByRunnerId.get(runner.id) ?? [],
    }))
}

function buildActiveSandboxesOverview(
  sandboxes: readonly Sandbox[],
  sessions: readonly SandboxSession[],
  runners: readonly SandboxRunner[],
  jobsByRunnerId: ReadonlyMap<string, FlowDispatchJob[]>,
): ActiveMachineOverview[] {
  const remoteRunners = runners.filter((r) => r.environment === 'remote')
  const matchedRemoteRunnerIds = new Set<string>()
  const activeSandboxes: ActiveMachineOverview[] = []

  for (const sandbox of sandboxes) {
    const matchingRunner = findMatchingRemoteRunner(sandbox, remoteRunners)
    if (matchingRunner) {
      matchedRemoteRunnerIds.add(matchingRunner.id)
    }
    const runningFlows = matchingRunner ? (jobsByRunnerId.get(matchingRunner.id) ?? []) : []
    if (
      (sandbox.status === 'stopped' || sandbox.status === 'terminated') &&
      runningFlows.length === 0
    ) {
      continue
    }
    const activeSession = sessions.find((s) => s.sandboxId === sandbox.id) ?? null
    activeSandboxes.push({
      kind: 'sandbox',
      id: sandbox.id,
      displayName: sandbox.instanceName,
      ownerLabel: sandbox.userId,
      status: sandbox.status,
      runnerId: matchingRunner?.id ?? null,
      sandboxId: sandbox.id,
      providerKind: sandbox.providerKind,
      muxBackend: matchingRunner?.muxBackend ?? activeSession?.muxBackend ?? 'herdr',
      muxSession:
        matchingRunner?.muxSession ?? activeSession?.muxSessionName ?? DEFAULT_FLOWS_SESSION,
      defaultHarness: matchingRunner?.defaultHarness ?? null,
      activeJobs: matchingRunner?.activeJobs ?? runningFlows.length,
      maxConcurrency: matchingRunner?.maxConcurrency ?? 1,
      lastHeartbeatAt: matchingRunner?.lastHeartbeatAt ?? sandbox.lastActiveAt,
      runningFlows,
    })
  }

  for (const orphanRemote of remoteRunners) {
    if (matchedRemoteRunnerIds.has(orphanRemote.id)) continue
    const runningFlows = jobsByRunnerId.get(orphanRemote.id) ?? []
    if (orphanRemote.status === 'offline' && runningFlows.length === 0) continue
    activeSandboxes.push({
      kind: 'sandbox',
      id: orphanRemote.sandboxId ?? orphanRemote.id,
      displayName: orphanRemote.displayName,
      ownerLabel: orphanRemote.userId,
      status: orphanRemote.status === 'online' ? 'ready' : orphanRemote.status,
      runnerId: orphanRemote.id,
      sandboxId: orphanRemote.sandboxId,
      providerKind: 'webhook',
      muxBackend: orphanRemote.muxBackend,
      muxSession: orphanRemote.muxSession,
      defaultHarness: orphanRemote.defaultHarness,
      activeJobs: orphanRemote.activeJobs,
      maxConcurrency: orphanRemote.maxConcurrency,
      lastHeartbeatAt: orphanRemote.lastHeartbeatAt,
      runningFlows,
    })
  }

  return activeSandboxes
}

function matchesRemoteRunnerToSandbox(
  sandbox: Pick<Sandbox, 'id' | 'instanceName'>,
  runner: Pick<SandboxRunner, 'sandboxId' | 'runnerKey' | 'displayName'>,
): boolean {
  if (runner.sandboxId === sandbox.id) return true
  if (runner.sandboxId === `sandbox-${sandbox.instanceName}`) return true
  if (runner.runnerKey === sandbox.instanceName) return true
  if (runner.runnerKey.includes(`:${sandbox.instanceName}`)) return true
  return (
    runner.displayName === sandbox.instanceName ||
    runner.displayName.startsWith(`${sandbox.instanceName} `)
  )
}

function findMatchingRemoteRunner(
  sandbox: Pick<Sandbox, 'id' | 'instanceName'>,
  remoteRunners: readonly SandboxRunner[],
): SandboxRunner | null {
  return (
    remoteRunners.find((r) => r.sandboxId === sandbox.id) ??
    remoteRunners.find((r) => matchesRemoteRunnerToSandbox(sandbox, r)) ??
    null
  )
}

async function probeProviderStatusWithTimeout(
  provider: SandboxProvider,
  externalId: string,
  timeoutMs: number,
): Promise<'ready' | 'stopped' | 'missing'> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      provider.status(externalId),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Sandbox provider status timed out after ${timeoutMs}ms`))
        }, timeoutMs)
        if (typeof timer.unref === 'function') timer.unref()
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

function isRecentlyOffline(
  runner: Pick<SandboxRunner, 'lastHeartbeatAt' | 'updatedAt'>,
  nowMs: number,
  ttlMs: number,
): boolean {
  if (ttlMs <= 0) return false
  const lastSeenMs = Date.parse(runner.lastHeartbeatAt || runner.updatedAt)
  if (!Number.isFinite(lastSeenMs)) return false
  return nowMs - lastSeenMs < ttlMs
}
