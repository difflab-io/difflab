import { randomUUID } from 'node:crypto'
import type {
  DifflabDb,
  ExecutionEnvironment,
  ExecutionJob,
  ExecutionJobKind,
  ExecutionJobStatus,
  ExecutionMuxBackend,
  ExecutionRunner,
  ExecutionSandbox,
  ExecutionTargetEnvironment,
  SandboxRuntimeKind,
} from 'difflab-db'
import {
  decodeWakePayload,
  emitCanonicalFailureEvent,
  encodeWakePayload,
  signConnectRunnerToken,
  type SandboxRuntime,
  type WakeBus,
} from 'sandbox'
import type { ILogLayer } from 'utils/logx'
import type { SandboxCallbackDispatcher } from './callbacks.js'
import type { SandboxApiConfig } from './config.js'

// Constants -------------------------------------------------------------------
export const SANDBOX_WAKE_CHANNEL = 'difflab_sandbox_wake'
const WATCH_PING_INTERVAL_MS = 15_000

// Types -----------------------------------------------------------------------
export type WatchAssignmentEvent = {
  readonly eventKind: 'job_available' | 'job_canceled' | 'job_fenced' | 'ping'
  readonly jobId: string
  readonly reason: string
  readonly timestamp: string
}

export type SandboxApiServiceOptions = {
  readonly db: DifflabDb
  readonly runtime: SandboxRuntime
  readonly wakeBus: WakeBus
  readonly callbacks: SandboxCallbackDispatcher
  readonly config: SandboxApiConfig
  readonly logger: ILogLayer
  readonly autoProvisionRemoteSandboxes?: boolean
  readonly remoteSandboxCommand?: (job: ExecutionJob) => readonly string[]
}

// API -------------------------------------------------------------------------
/** Core domain service implementing isolated sandbox provisioning, SKIP LOCKED job queueing, and outbound runner orchestration. */
export class SandboxApiService {
  private readonly db: DifflabDb
  private readonly runtime: SandboxRuntime
  private readonly wakeBus: WakeBus
  private readonly callbacks: SandboxCallbackDispatcher
  private readonly config: SandboxApiConfig
  private readonly logger: ILogLayer
  private readonly autoProvisionRemoteSandboxes: boolean
  private readonly remoteSandboxCommand?: (job: ExecutionJob) => readonly string[]

  constructor(options: SandboxApiServiceOptions) {
    this.db = options.db
    this.runtime = options.runtime
    this.wakeBus = options.wakeBus
    this.callbacks = options.callbacks
    this.config = options.config
    this.logger = options.logger
    this.autoProvisionRemoteSandboxes =
      options.autoProvisionRemoteSandboxes ?? options.config.SANDBOX_AUTO_PROVISION
    this.remoteSandboxCommand = options.remoteSandboxCommand
  }

  /** Enqueue a job with Postgres `idempotency_key` and active `dedupe_key` guards and local/remote routing. */
  async dispatchJob(input: {
    readonly organizationId: string
    readonly workspaceId?: string | null
    readonly workspaceKey: string
    readonly flowRunId?: string
    readonly parentFlowRunId?: string | null
    readonly targetUserId?: string | null
    readonly requestedByUserId?: string | null
    readonly idempotencyKey: string
    readonly dedupeKey?: string | null
    readonly jobKind?: ExecutionJobKind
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
    readonly callbackUrl?: string | null
    readonly metadataJson?: string | null
    readonly requestId?: string | null
    readonly image?: string | null
    readonly localGraceMs?: number
    readonly maxAttempts?: number
  }): Promise<{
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
      input.localGraceMs && input.localGraceMs > 0
        ? input.localGraceMs
        : this.config.SANDBOX_LOCAL_GRACE_MS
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
      if (!hasRemoteRunner && this.autoProvisionRemoteSandboxes) {
        job = await this.provisionRemoteSandboxForJob(job)
      }
      await this.publishWake({
        eventKind: 'job_available',
        organizationId: job.organizationId,
        targetEnvironment: 'remote',
        targetUserId: null,
        jobId: job.id,
      })
    } else {
      await this.publishWake({
        eventKind: 'job_available',
        organizationId: job.organizationId,
        targetEnvironment: 'local',
        targetUserId: job.targetUserId,
        jobId: job.id,
      })
    }

    this.callbacks.schedule('job.queued', job)
    return { job, deduplicated: false, dedupeReason: null }
  }

  /** Fetch an execution job by ID within an organization. */
  async getJob(organizationId: string, jobId: string): Promise<ExecutionJob | null> {
    return await this.db.execution.getJobById(organizationId, jobId)
  }

  /** Cancel a queued, leased, or running job, notify its runner stream, and release its remote sandbox if any. */
  async cancelJob(
    organizationId: string,
    jobId: string,
    reason?: string,
  ): Promise<{ readonly job: ExecutionJob | null; readonly canceled: boolean }> {
    const res = await this.db.execution.cancelJob(organizationId, jobId, reason)
    if (!res.job || !res.canceled) return res

    await this.publishWake({
      eventKind: 'job_canceled',
      organizationId,
      runnerId: res.job.runnerId,
      jobId: res.job.id,
      reason: reason?.trim() || 'Canceled by caller',
    })

    if (res.job.sandboxId && res.job.sandboxExternalRef) {
      await this.releaseSandboxQuietly(
        organizationId,
        res.job.sandboxId,
        res.job.sandboxExternalRef,
      )
    }

    this.callbacks.schedule('job.canceled', res.job)
    return res
  }

  /** List isolated sandboxes belonging to an organization. */
  async listSandboxes(
    organizationId: string,
    options: { readonly workspaceId?: string; readonly includeTerminated?: boolean } = {},
  ): Promise<ExecutionSandbox[]> {
    return await this.db.execution.listSandboxes(organizationId, options)
  }

  /** Provision a new remote sandbox via the configured `SandboxRuntime` driver. */
  async acquireSandbox(input: {
    readonly organizationId: string
    readonly workspaceId?: string | null
    readonly jobId?: string | null
    readonly image?: string
    readonly runtimeClass?: string
    readonly env?: Readonly<Record<string, string>>
    readonly command?: readonly string[]
  }): Promise<ExecutionSandbox> {
    const sandboxId = randomUUID()
    const handle = await this.runtime
      .acquire({
        sandboxId,
        organizationId: input.organizationId,
        workspaceId: input.workspaceId ?? null,
        jobId: input.jobId ?? null,
        image: input.image || this.config.SANDBOX_DEFAULT_IMAGE,
        runtimeClass: input.runtimeClass || this.config.SANDBOX_RUNTIME_CLASS,
        namespace: this.config.SANDBOX_NAMESPACE,
        env: input.env,
        command: input.command,
      })
      .catch(async (error) => {
        const msg = error instanceof Error ? error.message : String(error)
        await emitCanonicalFailureEvent({
          logger: this.logger,
          event: 'sandbox.acquire_failed',
          service: 'difflab-sandbox-api',
          message: msg,
          organizationId: input.organizationId,
          metadata: {
            sandbox_id: sandboxId,
            job_id: input.jobId ?? null,
            runtime_kind: this.runtime.kind(),
          },
          alertWebhookUrl: this.config.DIFFLAB_ALERT_WEBHOOK_URL,
        })
        throw error
      })

    return await this.db.execution.createSandbox({
      id: sandboxId,
      organizationId: input.organizationId,
      workspaceId: input.workspaceId ?? null,
      environment: 'remote',
      runtimeKind: handle.runtimeKind,
      externalRef: handle.externalRef,
      runtimeClass: handle.runtimeClass,
      image: handle.image,
      status: handle.status,
    })
  }

  /** Release or hibernate a managed remote sandbox. */
  async releaseSandbox(
    organizationId: string,
    sandboxId: string,
    options: { readonly hibernate?: boolean } = {},
  ): Promise<{ readonly sandbox: ExecutionSandbox | null; readonly released: boolean }> {
    const existing = await this.db.execution.getSandboxById(organizationId, sandboxId)
    if (!existing) return { sandbox: null, released: false }
    await this.runtime.release(existing.externalRef, options)
    const nextStatus = options.hibernate ? 'hibernated' : 'terminated'
    const updated = await this.db.execution.updateSandboxStatus(
      organizationId,
      sandboxId,
      nextStatus,
    )
    return { sandbox: updated, released: true }
  }

  /** List runners registered under an organization. */
  async listRunners(
    organizationId: string,
    options: { readonly includeOffline?: boolean } = {},
  ): Promise<ExecutionRunner[]> {
    return await this.db.execution.listRunners(organizationId, options)
  }

  /** Revoke a runner so it cannot claim future jobs. */
  async revokeRunner(
    organizationId: string,
    runnerId: string,
  ): Promise<{ readonly runner: ExecutionRunner | null; readonly revoked: boolean }> {
    const updated = await this.db.execution.revokeRunner(organizationId, runnerId)
    return { runner: updated, revoked: Boolean(updated) }
  }

  /** Register or refresh a local or remote outbound runner. */
  async registerRunner(input: {
    readonly organizationId: string
    readonly userId?: string | null
    readonly sandboxId?: string | null
    readonly runnerKey: string
    readonly displayName: string
    readonly environment: ExecutionEnvironment
    readonly runtimeKind: SandboxRuntimeKind
    readonly muxBackend?: ExecutionMuxBackend
    readonly maxConcurrency?: number
  }): Promise<{
    readonly runner: ExecutionRunner
    readonly heartbeatIntervalMs: number
    readonly presenceLeaseMs: number
    readonly jobLeaseMs: number
  }> {
    if (
      input.environment === 'local' &&
      input.runtimeKind !== 'host' &&
      input.runtimeKind !== 'docker'
    ) {
      throw new Error(
        `Local runners only support host or docker runtime_kind, got ${input.runtimeKind}`,
      )
    }
    const runner = await this.db.execution.upsertRunner({
      ...input,
      presenceLeaseMs: this.config.SANDBOX_PRESENCE_LEASE_MS,
    })
    return {
      runner,
      heartbeatIntervalMs: Math.max(5_000, Math.floor(this.config.SANDBOX_PRESENCE_LEASE_MS / 3)),
      presenceLeaseMs: this.config.SANDBOX_PRESENCE_LEASE_MS,
      jobLeaseMs:
        runner.environment === 'local'
          ? this.config.SANDBOX_LOCAL_JOB_LEASE_MS
          : this.config.SANDBOX_REMOTE_JOB_LEASE_MS,
    }
  }

  /** Stream assignment wakeups, cancellations, and fences to a connected runner over `WakeBus`. */
  async *watchAssignments(
    input: {
      readonly organizationId: string
      readonly runnerId: string
      readonly activeJobIds?: readonly string[]
    },
    signal: AbortSignal,
  ): AsyncGenerator<WatchAssignmentEvent> {
    const runner = await this.db.execution.getRunnerById(input.organizationId, input.runnerId)
    if (!runner || runner.status === 'revoked') {
      return
    }

    const queue: WatchAssignmentEvent[] = []
    let notifyWaiter: (() => void) | null = null
    const pushEvent = (evt: WatchAssignmentEvent) => {
      queue.push(evt)
      if (notifyWaiter) {
        const fn = notifyWaiter
        notifyWaiter = null
        fn()
      }
    }

    const unsubscribe = await this.wakeBus.subscribe(SANDBOX_WAKE_CHANNEL, (bytes) => {
      const msg = decodeWakePayload(bytes)
      if (!msg || msg.organizationId !== runner.organizationId) return
      const kind = String(msg.eventKind ?? '')
      if (kind === 'job_canceled' || kind === 'job_fenced') {
        const targetRunnerId = typeof msg.runnerId === 'string' ? msg.runnerId : null
        const jobId = typeof msg.jobId === 'string' ? msg.jobId : ''
        if (
          !targetRunnerId ||
          targetRunnerId === runner.id ||
          (input.activeJobIds && input.activeJobIds.includes(jobId))
        ) {
          pushEvent({
            eventKind: kind,
            jobId,
            reason: typeof msg.reason === 'string' ? msg.reason : kind,
            timestamp: new Date().toISOString(),
          })
        }
        return
      }

      if (kind === 'job_available') {
        if (runner.environment === 'local') {
          if (msg.targetEnvironment === 'remote') return
          if (!runner.userId || msg.targetUserId !== runner.userId) return
        } else {
          if (msg.targetEnvironment === 'local') return
        }
        pushEvent({
          eventKind: 'job_available',
          jobId: typeof msg.jobId === 'string' ? msg.jobId : '',
          reason: 'queued',
          timestamp: new Date().toISOString(),
        })
      }
    })

    // Immediately probe once on stream connect/reconnect so queued jobs are never missed.
    pushEvent({
      eventKind: 'job_available',
      jobId: '',
      reason: 'stream_connected',
      timestamp: new Date().toISOString(),
    })

    const pingTimer = setInterval(() => {
      pushEvent({
        eventKind: 'ping',
        jobId: '',
        reason: 'keepalive',
        timestamp: new Date().toISOString(),
      })
    }, WATCH_PING_INTERVAL_MS)
    pingTimer.unref()

    const onAbort = () => {
      if (notifyWaiter) {
        const fn = notifyWaiter
        notifyWaiter = null
        fn()
      }
    }
    signal.addEventListener('abort', onAbort, { once: true })

    try {
      while (!signal.aborted) {
        while (queue.length > 0 && !signal.aborted) {
          yield queue.shift()!
        }
        if (signal.aborted) break
        await new Promise<void>((resolve) => {
          notifyWaiter = resolve
        })
      }
    } finally {
      clearInterval(pingTimer)
      signal.removeEventListener('abort', onAbort)
      await unsubscribe().catch(() => undefined)
    }
  }

  /** Atomically claim the next eligible queued job (`FOR UPDATE SKIP LOCKED`) with strict local user isolation. */
  async claimJob(input: {
    readonly organizationId: string
    readonly runnerId: string
    readonly targetJobId?: string | null
  }): Promise<{
    readonly claimed: boolean
    readonly job: ExecutionJob | null
    readonly leaseToken: string
    readonly leaseExpiresAt: string
    readonly syncToken: string
  }> {
    const claimed = await this.db.execution.claimNextJob({
      organizationId: input.organizationId,
      runnerId: input.runnerId,
      targetJobId: input.targetJobId,
      localLeaseMs: this.config.SANDBOX_LOCAL_JOB_LEASE_MS,
      remoteLeaseMs: this.config.SANDBOX_REMOTE_JOB_LEASE_MS,
    })
    if (!claimed) {
      return { claimed: false, job: null, leaseToken: '', leaseExpiresAt: '', syncToken: '' }
    }
    this.callbacks.schedule('job.leased', claimed.job)
    return {
      claimed: true,
      job: claimed.job,
      leaseToken: claimed.leaseToken,
      leaseExpiresAt: claimed.leaseExpiresAt,
      syncToken: claimed.job.syncToken ?? '',
    }
  }

  /** Renew an active lease and emit state/phase callbacks; returns `fenced: true` on split-brain stale token. */
  async heartbeatJob(input: {
    readonly organizationId: string
    readonly runnerId: string
    readonly jobId: string
    readonly leaseToken: string
    readonly currentPhase?: string | null
    readonly markRunning?: boolean
  }): Promise<{
    readonly ok: boolean
    readonly fenced: boolean
    readonly cancelRequested: boolean
    readonly leaseExpiresAt: string
    readonly message: string
  }> {
    const res = await this.db.execution.heartbeatJob({
      ...input,
      localLeaseMs: this.config.SANDBOX_LOCAL_JOB_LEASE_MS,
      remoteLeaseMs: this.config.SANDBOX_REMOTE_JOB_LEASE_MS,
      presenceLeaseMs: this.config.SANDBOX_PRESENCE_LEASE_MS,
    })

    if (res.fenced) {
      await emitCanonicalFailureEvent({
        logger: this.logger,
        event: 'sandbox.job_fenced',
        service: 'difflab-sandbox-api',
        severity: 'WARNING',
        message: res.message,
        requestId: res.job?.requestId,
        organizationId: input.organizationId,
        metadata: { job_id: input.jobId, runner_id: input.runnerId },
        alertWebhookUrl: this.config.DIFFLAB_ALERT_WEBHOOK_URL,
      })
    } else if (res.ok && res.job) {
      if (res.statusChanged && res.job.status === 'running') {
        this.callbacks.schedule('job.running', res.job)
      } else if (res.phaseChanged) {
        this.callbacks.schedule('job.phase_changed', res.job)
      }
    }

    return {
      ok: res.ok,
      fenced: res.fenced,
      cancelRequested: res.cancelRequested,
      leaseExpiresAt: res.leaseExpiresAt ?? '',
      message: res.message,
    }
  }

  /** Report terminal job outcome, release ephemeral remote sandbox, and deliver signed callback. */
  async completeJob(input: {
    readonly organizationId: string
    readonly runnerId: string
    readonly jobId: string
    readonly leaseToken: string
    readonly status: Extract<
      ExecutionJobStatus,
      'completed' | 'failed' | 'canceled' | 'interrupted'
    >
    readonly exitCode?: number | null
    readonly errorMessage?: string | null
    readonly logTail?: string | null
    readonly usageJson?: string | null
  }): Promise<{
    readonly ok: boolean
    readonly fenced: boolean
    readonly job: ExecutionJob | null
  }> {
    const res = await this.db.execution.completeJob(input)
    if (res.fenced) {
      await emitCanonicalFailureEvent({
        logger: this.logger,
        event: 'sandbox.job_fenced',
        service: 'difflab-sandbox-api',
        severity: 'WARNING',
        message: 'job.fenced: completeJob rejected stale lease_token',
        requestId: res.job?.requestId,
        organizationId: input.organizationId,
        metadata: { job_id: input.jobId, runner_id: input.runnerId },
        alertWebhookUrl: this.config.DIFFLAB_ALERT_WEBHOOK_URL,
      })
      return res
    }

    if (res.ok && res.job) {
      if (res.job.sandboxId && res.job.sandboxExternalRef) {
        await this.releaseSandboxQuietly(
          res.job.organizationId,
          res.job.sandboxId,
          res.job.sandboxExternalRef,
        )
      }

      if (res.job.status === 'failed' || res.job.status === 'interrupted') {
        await emitCanonicalFailureEvent({
          logger: this.logger,
          event: 'sandbox.job_failed',
          service: 'difflab-sandbox-api',
          message: res.job.errorMessage ?? `Job ${res.job.id} ended with ${res.job.status}`,
          requestId: res.job.requestId,
          organizationId: res.job.organizationId,
          metadata: {
            job_id: res.job.id,
            flow_name: res.job.flowName,
            exit_code: res.job.exitCode,
            runtime_kind: res.job.runtimeKind,
          },
          alertWebhookUrl: this.config.DIFFLAB_ALERT_WEBHOOK_URL,
        })
      }

      const eventMap: Record<
        Extract<ExecutionJobStatus, 'completed' | 'failed' | 'canceled' | 'interrupted'>,
        'job.completed' | 'job.failed' | 'job.canceled' | 'job.interrupted'
      > = {
        completed: 'job.completed',
        failed: 'job.failed',
        canceled: 'job.canceled',
        interrupted: 'job.interrupted',
      }
      this.callbacks.schedule(eventMap[input.status], res.job)
    }

    return res
  }

  /** Periodic background sweep for expired runner leases and auto-mode local grace spills. */
  async sweepBackgroundTick(nowIso: string = new Date().toISOString()): Promise<{
    readonly expiredCount: number
    readonly spilledCount: number
  }> {
    await this.db.execution.expireStaleRunners(nowIso)
    const expired = await this.db.execution.sweepExpiredLeases(nowIso)
    for (const item of expired) {
      await this.publishWake({
        eventKind: 'job_fenced',
        organizationId: item.job.organizationId,
        runnerId: item.previousRunnerId,
        jobId: item.job.id,
        reason: 'lease_expired',
      })
      if (item.requeued) {
        if (this.autoProvisionRemoteSandboxes) {
          await this.provisionRemoteSandboxForJob(item.job).catch(() => undefined)
        }
        await this.publishWake({
          eventKind: 'job_available',
          organizationId: item.job.organizationId,
          targetEnvironment: 'remote',
          targetUserId: null,
          jobId: item.job.id,
        })
      } else {
        this.callbacks.schedule('job.interrupted', item.job)
      }
    }

    const spillReady = await this.db.execution.listSpillReadyJobs(nowIso)
    for (const job of spillReady) {
      if (this.autoProvisionRemoteSandboxes) {
        await this.provisionRemoteSandboxForJob(job).catch(() => undefined)
      }
      await this.publishWake({
        eventKind: 'job_available',
        organizationId: job.organizationId,
        targetEnvironment: 'remote',
        targetUserId: null,
        jobId: job.id,
      })
    }

    return { expiredCount: expired.length, spilledCount: spillReady.length }
  }

  // Helpers -------------------------------------------------------------------
  private async provisionRemoteSandboxForJob(job: ExecutionJob): Promise<ExecutionJob> {
    const sandboxId = randomUUID()
    const bootstrapToken = await signConnectRunnerToken(
      {
        organizationId: job.organizationId,
        environment: 'remote',
        sandboxId,
        ttlSeconds: 3_600,
      },
      this.config.SANDBOX_SERVICE_JWT_SECRET,
    )

    const env: Record<string, string> = {
      DIFFLAB_JOB_ID: job.id,
      DIFFLAB_ORG: job.organizationId,
      DIFFLAB_WORKSPACE: job.workspaceKey,
      SANDBOX_BOOTSTRAP_TOKEN: bootstrapToken,
      ...(this.config.SANDBOX_API_PUBLIC_URL
        ? { SANDBOX_API_URL: this.config.SANDBOX_API_PUBLIC_URL }
        : {}),
      ...(job.syncToken ? { DIFFLAB_SYNC_TOKEN: job.syncToken } : {}),
      ...(job.repoUrl ? { DIFFLAB_REPO_URL: job.repoUrl } : {}),
      ...(job.branchName ? { DIFFLAB_BRANCH: job.branchName } : {}),
    }

    const command = this.remoteSandboxCommand
      ? this.remoteSandboxCommand(job)
      : ['difflab', 'sandbox', 'up', '--env', 'remote', '--once']

    const sandbox = await this.acquireSandbox({
      organizationId: job.organizationId,
      workspaceId: job.workspaceId,
      jobId: job.id,
      image: job.image || this.config.SANDBOX_DEFAULT_IMAGE,
      runtimeClass: this.config.SANDBOX_RUNTIME_CLASS,
      env,
      command,
    })

    const updated = await this.db.execution.attachSandboxToJob(job.organizationId, job.id, {
      id: sandbox.id,
      externalRef: sandbox.externalRef,
      runtimeKind: sandbox.runtimeKind,
    })
    return updated ?? job
  }

  private async releaseSandboxQuietly(
    organizationId: string,
    sandboxId: string,
    externalRef: string,
  ): Promise<void> {
    try {
      await this.runtime.release(externalRef)
      await this.db.execution.updateSandboxStatus(organizationId, sandboxId, 'terminated')
    } catch (error) {
      this.logger
        .withMetadata({
          sandbox_id: sandboxId,
          external_ref: externalRef,
          error: error instanceof Error ? error.message : String(error),
        })
        .warn('Failed to release remote sandbox cleanly')
    }
  }

  private async publishWake(payload: Record<string, unknown>): Promise<void> {
    try {
      await this.wakeBus.publish(SANDBOX_WAKE_CHANNEL, encodeWakePayload(payload))
    } catch (error) {
      this.logger
        .withMetadata({ error: error instanceof Error ? error.message : String(error) })
        .warn('WakeBus publish failed')
    }
  }
}
