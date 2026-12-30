import { randomUUID } from 'node:crypto'
import type {
  DifflabDb,
  ExecutionEnvironment,
  ExecutionJob,
  ExecutionMuxBackend,
  ExecutionRunner,
  ExecutionSandbox,
  ExecutionTargetEnvironment,
  SandboxRuntimeKind,
} from 'difflab-db'
import { createLibLogger, type ILogLayer } from 'utils/logx'
import { emitCanonicalFailureEvent } from '../alerts.js'
import { signSandboxRunnerToken } from '../auth.js'
import type { SandboxRuntime, WakeBus } from '../core/types.js'
import { decodeWakePayload, encodeWakePayload } from '../wake-bus/wake-bus.js'

// Constants -------------------------------------------------------------------
export const SANDBOX_WAKE_CHANNEL = 'difflab_sandbox_wake'
export const WEB_EVENTS_CHANNEL = 'difflab_web_events'
const DEFAULT_LOCAL_GRACE_MS = 10_000
const DEFAULT_SANDBOX_IMAGE = 'ghcr.io/difflab-io/difflab-sandbox-runner:latest'
const MAX_LOG_TAIL_BYTES = 16_384
const MAX_LOG_TAIL_LINES = 100
const libLogger = createLibLogger(['difflab', 'sandbox', 'control'])

// Types -----------------------------------------------------------------------
/** Lightweight wake event sent to outbound runner SSE streams (`/api/sandboxes/runners/stream`). */
export type RunnerWakeEvent = {
  readonly eventKind: 'job.assigned' | 'job.cancel'
  readonly organizationId: string
  readonly targetEnvironment: ExecutionEnvironment
  readonly targetUserId: string | null
  readonly jobId: string
  readonly reason: string
  readonly timestamp: string
}

/** Browser SSE event envelope broadcast across `difflab-web` replicas via `WakeBus`. */
export type SandboxWebEvent = {
  readonly topic: 'flows' | 'sandboxes'
  readonly organizationId: string
  readonly event: string
  readonly data: Record<string, unknown>
  readonly timestamp: string
}

/** Model usage summary submitted by a runner upon job completion. */
export type JobCompletionModelUsage = {
  readonly harness?: string | null
  readonly provider?: string | null
  readonly model: string
  readonly tokensInput?: number | null
  readonly tokensOutput?: number | null
  readonly tokensCached?: number | null
  readonly costUsdMicros?: number | null
}

/** Usage summary submitted by a runner upon job completion. */
export type JobCompletionUsage = {
  readonly durationMs?: number | null
  readonly tokensInput?: number | null
  readonly tokensOutput?: number | null
  readonly tokensCached?: number | null
  readonly costUsdMicros?: number | null
  readonly modelUsage?: readonly JobCompletionModelUsage[]
}

/** Input accepted by `SandboxOrchestrator.dispatchJob`. */
export type DispatchExecutionJobInput = {
  readonly organizationId: string
  readonly workspaceId?: string | null
  readonly workspaceKey: string
  readonly flowRunId?: string
  readonly parentFlowRunId?: string | null
  readonly targetUserId?: string | null
  readonly requestedByUserId?: string | null
  readonly idempotencyKey: string
  readonly dedupeKey?: string | null
  readonly flowName: string
  readonly prompt?: string | null
  readonly command?: string | null
  readonly repoUrl?: string | null
  readonly repoSlug?: string | null
  readonly branchName?: string | null
  readonly sourceKind?: string
  readonly externalRef?: string | null
  readonly targetEnvironment?: ExecutionTargetEnvironment
  readonly syncToken?: string | null
  readonly metadataJson?: string | null
  readonly requestId?: string | null
  readonly image?: string | null
  readonly localGraceMs?: number
  readonly maxAttempts?: number
}

/** Dependencies injected into `createSandboxOrchestrator`. */
export type SandboxOrchestratorOptions = {
  readonly db: DifflabDb
  readonly runtime: SandboxRuntime | null
  readonly wakeBus: WakeBus
  readonly runnerJwtSecret?: string
  readonly publicApiUrl?: string
  readonly defaultImage?: string
  readonly defaultNamespace?: string
  readonly defaultRuntimeClass?: string
  readonly defaultTemplateName?: string
  readonly localGraceMs?: number
  readonly autoProvisionRemoteSandboxes?: boolean
  readonly alertWebhookUrl?: string
  readonly logger?: ILogLayer
  readonly onWebEvent?: (event: SandboxWebEvent) => void | Promise<void>
}

// API -------------------------------------------------------------------------
/**
 * In-process Kubernetes + local-runner sandbox orchestrator consumed directly by `difflab-web`.
 * Owns Postgres `idempotency_key`/`dedupe_key` job queueing, `FOR UPDATE SKIP LOCKED` claims,
 * `lease_token` fencing, direct Kubernetes `SandboxRuntime` lifecycle, atomic `flow_runs` updates,
 * and `WakeBus` fan-out to browser and runner SSE streams.
 */
export class SandboxOrchestrator {
  private readonly db: DifflabDb
  private readonly runtime: SandboxRuntime | null
  private readonly wakeBus: WakeBus
  private readonly runnerJwtSecret: string
  private readonly publicApiUrl: string
  private readonly defaultImage: string
  private readonly defaultNamespace: string
  private readonly defaultRuntimeClass?: string
  private readonly defaultTemplateName?: string
  private readonly localGraceMs: number
  private readonly autoProvisionRemoteSandboxes: boolean
  private readonly alertWebhookUrl?: string
  private readonly logger?: ILogLayer
  private readonly onWebEvent?: (event: SandboxWebEvent) => void | Promise<void>

  constructor(options: SandboxOrchestratorOptions) {
    this.db = options.db
    this.runtime = options.runtime
    this.wakeBus = options.wakeBus
    this.runnerJwtSecret = options.runnerJwtSecret ?? ''
    this.publicApiUrl = options.publicApiUrl ?? ''
    this.defaultImage = options.defaultImage ?? DEFAULT_SANDBOX_IMAGE
    this.defaultNamespace = options.defaultNamespace ?? 'difflab-sandboxes'
    this.defaultRuntimeClass = options.defaultRuntimeClass
    this.defaultTemplateName = options.defaultTemplateName
    this.localGraceMs = options.localGraceMs ?? DEFAULT_LOCAL_GRACE_MS
    this.autoProvisionRemoteSandboxes =
      options.autoProvisionRemoteSandboxes ?? Boolean(options.runtime)
    this.alertWebhookUrl = options.alertWebhookUrl
    this.logger = options.logger
    this.onWebEvent = options.onWebEvent
  }

  /** Enqueue a job with Postgres `idempotency_key` and active `dedupe_key` guards and local/K8s routing. */
  async dispatchJob(input: DispatchExecutionJobInput): Promise<{
    readonly job: ExecutionJob
    readonly deduplicated: boolean
    readonly dedupeReason: 'idempotency_key' | 'dedupe_key' | null
  }> {
    const nowMs = Date.now()
    const nowIso = new Date(nowMs).toISOString()
    const targetUserId = input.targetUserId?.trim() || null
    const requestedTarget: ExecutionTargetEnvironment =
      !targetUserId && input.targetEnvironment !== 'remote'
        ? 'remote'
        : (input.targetEnvironment ?? 'auto')

    let hasOnlineLocal = false
    if (targetUserId && (requestedTarget === 'auto' || requestedTarget === 'local')) {
      hasOnlineLocal = await this.db.execution.hasOnlineLocalRunnerForUser(
        input.organizationId,
        targetUserId,
        nowIso,
      )
    }

    const graceMs =
      input.localGraceMs && input.localGraceMs > 0 ? input.localGraceMs : this.localGraceMs
    const shouldRouteRemoteNow =
      requestedTarget === 'remote' || (requestedTarget === 'auto' && !hasOnlineLocal)
    const localGraceUntil =
      requestedTarget === 'auto' && hasOnlineLocal ? new Date(nowMs + graceMs).toISOString() : null

    const result = await this.db.execution.enqueueJob({
      ...input,
      targetUserId,
      targetEnvironment: requestedTarget,
      assignedEnvironment: shouldRouteRemoteNow ? 'remote' : null,
      localGraceUntil,
      nowIso,
    })

    if (result.deduplicated) {
      return result
    }

    let job = result.job
    if (shouldRouteRemoteNow) {
      const hasRemoteRunner = await this.db.execution.hasOnlineRemoteRunner(
        job.organizationId,
        nowIso,
      )
      if (!hasRemoteRunner && this.autoProvisionRemoteSandboxes && this.runtime) {
        job = await this.provisionK8sSandboxForJob(job)
      }
      await this.publishRunnerWake({
        eventKind: 'job.assigned',
        organizationId: job.organizationId,
        targetEnvironment: 'remote',
        targetUserId: null,
        jobId: job.id,
        reason: 'job_queued',
      })
    } else {
      await this.publishRunnerWake({
        eventKind: 'job.assigned',
        organizationId: job.organizationId,
        targetEnvironment: 'local',
        targetUserId: job.targetUserId,
        jobId: job.id,
        reason: 'job_queued',
      })
    }

    await this.syncFlowRunState(job)
    await this.emitWebEvent('flows', job.organizationId, 'flow.status', {
      jobId: job.id,
      flowRunId: job.flowRunId,
      workspaceKey: job.workspaceKey,
      flowName: job.flowName,
      status: job.status,
      environment: job.assignedEnvironment,
      runtimeKind: job.runtimeKind,
    })

    return { job, deduplicated: false, dedupeReason: null }
  }

  /** Fetch an execution job by ID within an organization. */
  async getJob(organizationId: string, jobId: string): Promise<ExecutionJob | null> {
    return await this.db.execution.getJobById(organizationId, jobId)
  }

  /** List active execution jobs within an organization. */
  async listJobs(organizationId: string, limit = 100): Promise<ExecutionJob[]> {
    return await this.db.execution.listActiveJobs(organizationId, limit)
  }

  /** Cancel a queued, leased, or running job, notify its runner stream, and release its K8s sandbox if any. */
  async cancelJob(
    organizationId: string,
    jobId: string,
    reason?: string | null,
  ): Promise<{ readonly job: ExecutionJob | null; readonly canceled: boolean }> {
    const res = await this.db.execution.cancelJob(organizationId, jobId, reason ?? undefined)
    if (!res.job) return { job: null, canceled: false }

    if (res.canceled) {
      if (res.job.sandboxId && res.job.sandboxExternalRef && this.runtime) {
        await this.runtime.release(res.job.sandboxExternalRef).catch((error) => {
          libLogger.warn('Failed to release K8s sandbox on cancel ({ref}): {error}', {
            ref: res.job?.sandboxExternalRef ?? '',
            error: error instanceof Error ? error.message : String(error),
          })
        })
        await this.db.execution.updateSandboxStatus(organizationId, res.job.sandboxId, 'terminated')
      }

      await this.publishRunnerWake({
        eventKind: 'job.cancel',
        organizationId,
        targetEnvironment: res.job.assignedEnvironment ?? 'local',
        targetUserId: res.job.targetUserId,
        jobId: res.job.id,
        reason: reason?.trim() || 'canceled',
      })

      await this.syncFlowRunState(res.job)
      await this.emitWebEvent('flows', organizationId, 'flow.status', {
        jobId: res.job.id,
        flowRunId: res.job.flowRunId,
        workspaceKey: res.job.workspaceKey,
        flowName: res.job.flowName,
        status: res.job.status,
        reason: reason?.trim() || 'canceled',
      })
    }

    return res
  }

  /** Register or refresh an outbound local (`host`) or K8s (`--once`) runner. */
  async registerRunner(input: {
    readonly organizationId: string
    readonly userId?: string | null
    readonly sandboxId?: string | null
    readonly runnerKey: string
    readonly displayName: string
    readonly environment: ExecutionEnvironment
    readonly runtimeKind?: SandboxRuntimeKind
    readonly muxBackend?: ExecutionMuxBackend
    readonly maxConcurrency?: number
  }): Promise<ExecutionRunner> {
    const runtimeKind: SandboxRuntimeKind =
      input.runtimeKind ??
      (input.environment === 'local' ? 'host' : (this.runtime?.kind() ?? 'k8s-job'))
    const runner = await this.db.execution.upsertRunner({
      organizationId: input.organizationId,
      userId: input.environment === 'local' ? (input.userId ?? null) : null,
      sandboxId: input.sandboxId ?? null,
      runnerKey: input.runnerKey,
      displayName: input.displayName,
      environment: input.environment,
      runtimeKind,
      muxBackend: input.muxBackend ?? (input.environment === 'local' ? 'herdr' : 'none'),
      maxConcurrency: input.maxConcurrency ?? 2,
    })

    await this.emitWebEvent('sandboxes', input.organizationId, 'runner.status', {
      runnerId: runner.id,
      runnerKey: runner.runnerKey,
      displayName: runner.displayName,
      environment: runner.environment,
      runtimeKind: runner.runtimeKind,
      status: runner.status,
      activeJobs: runner.activeJobs,
    })
    return runner
  }

  /** List runners registered in an organization. */
  async listRunners(organizationId: string): Promise<ExecutionRunner[]> {
    return await this.db.execution.listRunners(organizationId)
  }

  /** Revoke a runner registration so it can no longer claim or heartbeat jobs. */
  async revokeRunner(organizationId: string, runnerId: string): Promise<boolean> {
    const revoked = await this.db.execution.revokeRunner(organizationId, runnerId)
    if (revoked) {
      await this.emitWebEvent('sandboxes', organizationId, 'runner.status', {
        runnerId,
        status: 'revoked',
      })
    }
    return Boolean(revoked)
  }

  /**
   * Atomically claim the next eligible queued job (`FOR UPDATE SKIP LOCKED`), enforcing strict
   * user-only isolation (`job.target_user_id = runner.user_id`) for local runners.
   */
  async claimJob(input: {
    readonly organizationId: string
    readonly runnerId: string
    readonly targetJobId?: string | null
  }): Promise<{ readonly job: ExecutionJob; readonly leaseToken: string } | null> {
    const claimed = await this.db.execution.claimNextJob({
      organizationId: input.organizationId,
      runnerId: input.runnerId,
      targetJobId: input.targetJobId ?? null,
    })
    if (!claimed) return null

    await this.syncFlowRunState(claimed.job)
    await this.emitWebEvent('flows', input.organizationId, 'flow.status', {
      jobId: claimed.job.id,
      flowRunId: claimed.job.flowRunId,
      workspaceKey: claimed.job.workspaceKey,
      flowName: claimed.job.flowName,
      status: claimed.job.status,
      environment: claimed.job.assignedEnvironment,
      runtimeKind: claimed.job.runtimeKind,
      runnerId: claimed.job.runnerId,
    })
    return claimed
  }

  /** Renew a job's lease and optionally advance `current_phase`, returning `{ fenced: true }` on stale `leaseToken`. */
  async heartbeatJob(input: {
    readonly organizationId: string
    readonly jobId: string
    readonly runnerId: string
    readonly leaseToken: string
    readonly currentPhase?: string | null
  }): Promise<{
    readonly job: ExecutionJob | null
    readonly fenced: boolean
    readonly canceled: boolean
  }> {
    const res = await this.db.execution.heartbeatJob(input)
    const canceled = res.job?.status === 'canceled'
    if (res.fenced) {
      await emitCanonicalFailureEvent({
        event: 'sandbox.job_fenced',
        organizationId: input.organizationId,
        metadata: { job_id: input.jobId, runner_id: input.runnerId },
        message: 'Stale lease_token rejected; runner must terminate local execution',
        logger: this.logger,
        alertWebhookUrl: this.alertWebhookUrl,
      })
      return { job: res.job, fenced: res.fenced, canceled }
    }

    if (res.job && input.currentPhase?.trim()) {
      await this.syncFlowRunState(res.job)
      await this.emitWebEvent('flows', input.organizationId, 'flow.phase', {
        jobId: res.job.id,
        flowRunId: res.job.flowRunId,
        workspaceKey: res.job.workspaceKey,
        flowName: res.job.flowName,
        status: res.job.status,
        currentPhase: res.job.currentPhase,
      })
    }

    return { job: res.job, fenced: res.fenced, canceled }
  }

  /** Complete or fail a leased job, atomically upsert `flow_runs`/Metrics, release K8s sandbox, and notify SSE. */
  async completeJob(input: {
    readonly organizationId: string
    readonly jobId: string
    readonly runnerId: string
    readonly leaseToken: string
    readonly status: 'completed' | 'failed'
    readonly exitCode?: number | null
    readonly errorMessage?: string | null
    readonly logTail?: string | null
    readonly usage?: JobCompletionUsage | null
  }): Promise<{ readonly job: ExecutionJob | null; readonly fenced: boolean }> {
    const boundedTail = boundLogTail(input.logTail ?? null)
    const res = await this.db.execution.completeJob({
      organizationId: input.organizationId,
      jobId: input.jobId,
      runnerId: input.runnerId,
      leaseToken: input.leaseToken,
      status: input.status,
      exitCode: input.exitCode ?? (input.status === 'completed' ? 0 : 1),
      errorMessage: input.errorMessage ?? null,
      logTail: boundedTail,
      usageJson: input.usage ? JSON.stringify(input.usage) : null,
    })

    if (res.fenced) {
      await emitCanonicalFailureEvent({
        event: 'sandbox.job_fenced',
        organizationId: input.organizationId,
        metadata: { job_id: input.jobId, runner_id: input.runnerId },
        message: 'Stale lease_token rejected on CompleteJob',
        logger: this.logger,
        alertWebhookUrl: this.alertWebhookUrl,
      })
      return res
    }

    if (!res.job) return res

    if (res.job.sandboxId && res.job.sandboxExternalRef && this.runtime) {
      const hibernate = this.runtime.kind() === 'agent-sandbox'
      await this.runtime.release(res.job.sandboxExternalRef, { hibernate }).catch((error) => {
        libLogger.warn('Failed to release K8s sandbox after job completion ({ref}): {error}', {
          ref: res.job?.sandboxExternalRef ?? '',
          error: error instanceof Error ? error.message : String(error),
        })
      })
      await this.db.execution.updateSandboxStatus(
        input.organizationId,
        res.job.sandboxId,
        hibernate ? 'hibernated' : 'terminated',
      )
      await this.emitWebEvent('sandboxes', input.organizationId, 'sandbox.status', {
        sandboxId: res.job.sandboxId,
        externalRef: res.job.sandboxExternalRef,
        status: hibernate ? 'hibernated' : 'terminated',
      })
    }

    await this.syncFlowRunState(res.job, input.usage ?? null)

    if (input.status === 'failed') {
      await emitCanonicalFailureEvent({
        event: 'sandbox.job_failed',
        organizationId: input.organizationId,
        requestId: res.job.requestId,
        metadata: {
          job_id: res.job.id,
          runner_id: input.runnerId,
          sandbox_id: res.job.sandboxId,
        },
        message: res.job.errorMessage ?? `Job exited with code ${res.job.exitCode ?? 1}`,
        logger: this.logger,
        alertWebhookUrl: this.alertWebhookUrl,
      })
    }

    await this.emitWebEvent('flows', input.organizationId, 'flow.completed', {
      jobId: res.job.id,
      flowRunId: res.job.flowRunId,
      workspaceKey: res.job.workspaceKey,
      flowName: res.job.flowName,
      status: res.job.status,
      exitCode: res.job.exitCode,
      errorMessage: res.job.errorMessage,
      logTail: res.job.logTail,
      usage: input.usage ?? null,
    })

    return res
  }

  /** List provisioned Kubernetes sandboxes in an organization. */
  async listSandboxes(organizationId: string): Promise<ExecutionSandbox[]> {
    return await this.db.execution.listSandboxes(organizationId)
  }

  /** Release or hibernate a provisioned Kubernetes sandbox. */
  async releaseSandbox(
    organizationId: string,
    sandboxId: string,
    options?: { readonly hibernate?: boolean },
  ): Promise<ExecutionSandbox | null> {
    const existing = await this.db.execution.getSandboxById(organizationId, sandboxId)
    if (!existing) return null
    if (this.runtime) {
      await this.runtime.release(existing.externalRef, options)
    }
    const nextStatus = options?.hibernate ? 'hibernated' : 'terminated'
    const updated = await this.db.execution.updateSandboxStatus(
      organizationId,
      sandboxId,
      nextStatus,
    )
    await this.emitWebEvent('sandboxes', organizationId, 'sandbox.status', {
      sandboxId,
      externalRef: existing.externalRef,
      status: nextStatus,
    })
    return updated
  }

  /** Reap expired runner leases (re-queueing eligible jobs or marking them interrupted) and spill expired local grace windows to K8s. */
  async sweepBackgroundOnce(nowIso = new Date().toISOString()): Promise<{
    readonly reapedCount: number
    readonly spilledCount: number
  }> {
    const reaped = await this.db.execution.sweepExpiredLeases(nowIso)
    for (const entry of reaped) {
      const { job } = entry
      await this.syncFlowRunState(job)
      await this.emitWebEvent('flows', job.organizationId, 'flow.status', {
        jobId: job.id,
        flowRunId: job.flowRunId,
        workspaceKey: job.workspaceKey,
        flowName: job.flowName,
        status: job.status,
      })
      if (job.status === 'queued' && this.autoProvisionRemoteSandboxes && this.runtime) {
        await this.provisionK8sSandboxForJob(job)
      }
    }

    let spilledCount = 0
    if (this.autoProvisionRemoteSandboxes && this.runtime) {
      const expiredGrace = await this.db.execution.listSpillReadyJobs(nowIso)
      for (const job of expiredGrace) {
        await this.provisionK8sSandboxForJob(job)
        spilledCount += 1
      }
    }

    return { reapedCount: reaped.length, spilledCount }
  }

  /** Subscribe to `WakeBus` job wakeups scoped strictly to an outbound runner's org and environment/user. */
  async subscribeRunnerWake(
    filter: {
      readonly organizationId: string
      readonly environment: ExecutionEnvironment
      readonly userId: string | null
    },
    onEvent: (event: RunnerWakeEvent) => void,
  ): Promise<() => Promise<void>> {
    return await this.wakeBus.subscribe(SANDBOX_WAKE_CHANNEL, (bytes) => {
      const parsed = decodeWakePayload(bytes)
      if (!parsed) return
      if (parsed.organizationId !== filter.organizationId) return
      if (parsed.targetEnvironment !== filter.environment) return
      if (filter.environment === 'local' && parsed.targetUserId !== filter.userId) return
      const eventKind =
        parsed.eventKind === 'job.assigned' || parsed.eventKind === 'job.cancel'
          ? parsed.eventKind
          : null
      const jobId = typeof parsed.jobId === 'string' ? parsed.jobId : ''
      if (!eventKind || !jobId) return
      onEvent({
        eventKind,
        organizationId: filter.organizationId,
        targetEnvironment: filter.environment,
        targetUserId: typeof parsed.targetUserId === 'string' ? parsed.targetUserId : null,
        jobId,
        reason: typeof parsed.reason === 'string' ? parsed.reason : '',
        timestamp:
          typeof parsed.timestamp === 'string' ? parsed.timestamp : new Date().toISOString(),
      })
    })
  }

  // Helpers -------------------------------------------------------------------
  private async provisionK8sSandboxForJob(job: ExecutionJob): Promise<ExecutionJob> {
    if (!this.runtime) return job
    const sandboxId = randomUUID()
    const image = job.image?.trim() || this.defaultImage

    let runnerToken = ''
    if (this.runnerJwtSecret) {
      runnerToken = await signSandboxRunnerToken(
        {
          organizationId: job.organizationId,
          environment: 'remote',
          sandboxId,
        },
        this.runnerJwtSecret,
      )
    }

    try {
      const handle = await this.runtime.acquire({
        sandboxId,
        organizationId: job.organizationId,
        workspaceId: job.workspaceId,
        jobId: job.id,
        image,
        namespace: this.defaultNamespace,
        runtimeClass: this.defaultRuntimeClass,
        templateName: this.defaultTemplateName,
        env: {
          DIFFLAB_RUNNER_ENVIRONMENT: 'remote',
          DIFFLAB_SANDBOX_ID: sandboxId,
          DIFFLAB_JOB_ID: job.id,
          ...(this.publicApiUrl ? { DIFFLAB_API_URL: this.publicApiUrl } : {}),
          ...(runnerToken ? { DIFFLAB_RUNNER_TOKEN: runnerToken } : {}),
        },
      })

      const sandbox = await this.db.execution.createSandbox({
        id: sandboxId,
        organizationId: job.organizationId,
        workspaceId: job.workspaceId,
        environment: 'remote',
        runtimeKind: handle.runtimeKind,
        externalRef: handle.externalRef,
        runtimeClass: handle.runtimeClass,
        image: handle.image,
        status: handle.status,
      })

      await this.emitWebEvent('sandboxes', job.organizationId, 'sandbox.status', {
        sandboxId: sandbox.id,
        externalRef: sandbox.externalRef,
        runtimeKind: sandbox.runtimeKind,
        runtimeClass: sandbox.runtimeClass,
        status: sandbox.status,
      })

      const attached = await this.db.execution.attachSandboxToJob(job.organizationId, job.id, {
        id: sandbox.id,
        externalRef: sandbox.externalRef,
        runtimeKind: handle.runtimeKind,
      })
      return attached ?? job
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      await emitCanonicalFailureEvent({
        event: 'sandbox.acquire_failed',
        organizationId: job.organizationId,
        requestId: job.requestId,
        metadata: { job_id: job.id, sandbox_id: sandboxId },
        message,
        logger: this.logger,
        alertWebhookUrl: this.alertWebhookUrl,
      })
      throw error
    }
  }

  private async publishRunnerWake(event: Omit<RunnerWakeEvent, 'timestamp'>): Promise<void> {
    const full: RunnerWakeEvent = {
      ...event,
      timestamp: new Date().toISOString(),
    }
    await this.wakeBus
      .publish(SANDBOX_WAKE_CHANNEL, encodeWakePayload(full as unknown as Record<string, unknown>))
      .catch((error) => {
        libLogger.warn('Failed to publish runner wake event: {error}', {
          error: error instanceof Error ? error.message : String(error),
        })
      })
  }

  private async emitWebEvent(
    topic: 'flows' | 'sandboxes',
    organizationId: string,
    event: string,
    data: Record<string, unknown>,
  ): Promise<void> {
    const full: SandboxWebEvent = {
      topic,
      organizationId,
      event,
      data,
      timestamp: new Date().toISOString(),
    }
    if (this.onWebEvent) {
      await this.onWebEvent(full)
      return
    }
    await this.wakeBus
      .publish(WEB_EVENTS_CHANNEL, encodeWakePayload(full as unknown as Record<string, unknown>))
      .catch((error) => {
        libLogger.warn('Failed to publish web SSE event: {error}', {
          error: error instanceof Error ? error.message : String(error),
        })
      })
  }

  private async syncFlowRunState(
    job: ExecutionJob,
    usage: JobCompletionUsage | null = null,
  ): Promise<void> {
    if (!job.workspaceId) return
    const statusMap: Record<
      ExecutionJob['status'],
      'running' | 'succeeded' | 'failed' | 'cancelled'
    > = {
      queued: 'running',
      leased: 'running',
      running: 'running',
      completed: 'succeeded',
      failed: 'failed',
      canceled: 'cancelled',
      interrupted: 'failed',
    }

    await this.db.metrics
      .recordFlowRuns(job.organizationId, [
        {
          id: job.flowRunId,
          workspaceId: job.workspaceId,
          workspaceKey: job.workspaceKey,
          repoSlug: job.repoSlug,
          executorType: job.requestedByUserId ? 'human' : 'bot',
          executorId: job.requestedByUserId ?? job.runnerId ?? 'difflab-sandbox',
          ownerUserId: job.requestedByUserId ?? job.targetUserId,
          attributedUserId: job.requestedByUserId ?? job.targetUserId,
          flowName: job.flowName,
          parentFlowRunId: job.parentFlowRunId,
          status: statusMap[job.status],
          branchName: job.branchName,
          environment: job.assignedEnvironment,
          runtimeKind: job.runtimeKind,
          currentPhase: job.currentPhase,
          logTail: job.logTail,
          dispatchJobId: job.id,
          startedAt: job.startedAt ?? job.createdAt,
          endedAt: job.completedAt,
          durationMs: usage?.durationMs ?? null,
          tokensInput: usage?.tokensInput ?? 0,
          tokensOutput: usage?.tokensOutput ?? 0,
          tokensCached: usage?.tokensCached ?? 0,
          costUsdMicros: usage?.costUsdMicros ?? 0,
          modelUsage: usage?.modelUsage?.map((m) => ({
            harness: m.harness ?? null,
            model: m.model,
            calls: 1,
            tokensInput: m.tokensInput ?? 0,
            tokensOutput: m.tokensOutput ?? 0,
            tokensCached: m.tokensCached ?? 0,
            costUsdMicros: m.costUsdMicros ?? 0,
          })),
        },
      ])
      .catch((error) => {
        libLogger.warn('Failed to sync flow_runs from execution job {jobId}: {error}', {
          jobId: job.id,
          error: error instanceof Error ? error.message : String(error),
        })
      })
  }
}

/** Factory helper creating a `SandboxOrchestrator`. */
export function createSandboxOrchestrator(
  options: SandboxOrchestratorOptions,
): SandboxOrchestrator {
  return new SandboxOrchestrator(options)
}

/** Bound failure log tail output to safe size and line limits (~100 lines, 16 KiB). */
export function boundLogTail(raw: string | null | undefined): string | null {
  if (!raw) return null
  const lines = raw.split(/\r?\n/)
  const tail = lines.slice(-MAX_LOG_TAIL_LINES).join('\n')
  if (Buffer.byteLength(tail, 'utf8') <= MAX_LOG_TAIL_BYTES) {
    return tail
  }
  return tail.slice(-MAX_LOG_TAIL_BYTES)
}
