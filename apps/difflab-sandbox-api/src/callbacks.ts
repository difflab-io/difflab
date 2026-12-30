import type { DifflabDb, ExecutionJob } from 'difflab-db'
import {
  emitCanonicalFailureEvent,
  signSandboxCallbackHeaders,
  type SandboxCallbackPayload,
} from 'sandbox'
import { REQUEST_ID_HEADER, type ILogLayer } from 'utils/logx'

// Constants -------------------------------------------------------------------
const DEFAULT_RETRY_DELAYS_MS = [200, 800, 2_000] as const

// Types -----------------------------------------------------------------------
/** Options for creating `SandboxCallbackDispatcher`. */
export type SandboxCallbackDispatcherOptions = {
  readonly db: DifflabDb
  readonly signingSecret: string
  readonly logger: ILogLayer
  readonly alertWebhookUrl?: string | null
  readonly retryDelaysMs?: readonly number[]
  readonly fetchImpl?: typeof fetch
}

// API -------------------------------------------------------------------------
/**
 * Dispatches `standardwebhooks` (`MIT`) signed state, phase, and completion callbacks to `difflab-web`
 * with bounded `5xx`/network retry backoff and Postgres `callback_status`/`callback_attempts`/`callback_last_error` audit tracking.
 */
export class SandboxCallbackDispatcher {
  private readonly db: DifflabDb
  private readonly signingSecret: string
  private readonly logger: ILogLayer
  private readonly alertWebhookUrl?: string | null
  private readonly retryDelaysMs: readonly number[]
  private readonly fetchImpl: typeof fetch
  private readonly inflight = new Set<Promise<void>>()

  constructor(options: SandboxCallbackDispatcherOptions) {
    this.db = options.db
    this.signingSecret = options.signingSecret
    this.logger = options.logger
    this.alertWebhookUrl = options.alertWebhookUrl
    this.retryDelaysMs = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  /** Enqueue a non-blocking callback delivery while tracking the promise for graceful drain. */
  schedule(event: SandboxCallbackPayload['event'], job: ExecutionJob): void {
    if (!job.callbackUrl?.trim()) return
    const task: Promise<void> = this.deliver(event, job)
      .then(() => undefined)
      .finally(() => {
        this.inflight.delete(task)
      })
    this.inflight.add(task)
  }

  /** Deliver a signed `standardwebhooks` callback with `5xx` retry backoff and persist audit columns. */
  async deliver(event: SandboxCallbackPayload['event'], job: ExecutionJob): Promise<boolean> {
    const callbackUrl = job.callbackUrl?.trim()
    if (!callbackUrl) return true

    const payload = buildCallbackPayload(event, job)
    const rawBody = JSON.stringify(payload)
    const maxAttempts = this.retryDelaysMs.length + 1
    let lastError: string | null = null
    let attemptsMade = 0

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      attemptsMade = attempt
      const headers = signSandboxCallbackHeaders(rawBody, this.signingSecret, {
        msgId: `msg_${job.id}_${event.replaceAll('.', '_')}_${attempt}`,
      })

      try {
        const res = await this.fetchImpl(callbackUrl, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...headers,
            ...(job.requestId ? { [REQUEST_ID_HEADER]: job.requestId } : {}),
          },
          body: rawBody,
          signal: AbortSignal.timeout(10_000),
        })

        if (res.ok) {
          await this.db.execution
            .recordCallbackAudit(job.id, {
              callbackStatus: 'delivered',
              callbackAttempts: job.callbackAttempts + attemptsMade,
              callbackLastError: null,
            })
            .catch(() => undefined)
          return true
        }

        const bodyText = (await res.text().catch(() => '')).slice(0, 300)
        lastError = `HTTP ${res.status}${bodyText ? `: ${bodyText}` : ''}`

        // Retry only on 5xx or 429; 4xx client/signature rejections fail immediately.
        if (res.status < 500 && res.status !== 429) {
          break
        }
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error)
      }

      const delayMs = this.retryDelaysMs[attempt - 1]
      if (delayMs !== undefined) {
        await new Promise((r) => setTimeout(r, delayMs))
      }
    }

    await this.db.execution
      .recordCallbackAudit(job.id, {
        callbackStatus: 'failed',
        callbackAttempts: job.callbackAttempts + attemptsMade,
        callbackLastError: lastError,
      })
      .catch(() => undefined)

    await emitCanonicalFailureEvent({
      logger: this.logger,
      event: 'sandbox.callback_failed',
      service: 'difflab-sandbox-api',
      message: lastError ?? 'Callback delivery failed',
      requestId: job.requestId,
      organizationId: job.organizationId,
      metadata: {
        job_id: job.id,
        callback_event: event,
        callback_url: callbackUrl,
        callback_attempts: job.callbackAttempts + attemptsMade,
      },
      alertWebhookUrl: this.alertWebhookUrl,
      fetchImpl: this.fetchImpl,
    })
    return false
  }

  /** Wait for any in-flight callback deliveries during graceful shutdown. */
  async drain(): Promise<void> {
    if (this.inflight.size === 0) return
    await Promise.allSettled(this.inflight)
  }
}

// Helpers ---------------------------------------------------------------------
function buildCallbackPayload(
  event: SandboxCallbackPayload['event'],
  job: ExecutionJob,
): SandboxCallbackPayload {
  let usage: SandboxCallbackPayload['usage'] = null
  if (job.usageJson) {
    try {
      usage = JSON.parse(job.usageJson) as SandboxCallbackPayload['usage']
    } catch {
      usage = null
    }
  }
  let metadata: Record<string, unknown> | null = null
  if (job.metadataJson) {
    try {
      metadata = JSON.parse(job.metadataJson) as Record<string, unknown>
    } catch {
      metadata = null
    }
  }

  return {
    event,
    jobId: job.id,
    flowRunId: job.flowRunId,
    parentFlowRunId: job.parentFlowRunId,
    organizationId: job.organizationId,
    workspaceId: job.workspaceId,
    workspaceKey: job.workspaceKey,
    flowName: job.flowName,
    jobKind: job.jobKind,
    status: job.status,
    environment: job.assignedEnvironment,
    runtimeKind: job.runtimeKind,
    runnerId: job.runnerId,
    sandboxId: job.sandboxId,
    currentPhase: job.currentPhase,
    branchName: job.branchName,
    repoSlug: job.repoSlug,
    externalRef: job.externalRef,
    targetUserId: job.targetUserId,
    requestedByUserId: job.requestedByUserId,
    exitCode: job.exitCode,
    errorMessage: job.errorMessage,
    logTail: job.logTail,
    requestId: job.requestId,
    usage,
    metadata,
    timestamp: new Date().toISOString(),
  }
}
