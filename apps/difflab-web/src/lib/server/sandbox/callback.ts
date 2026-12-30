import type { DifflabDb, FlowRunStatus } from 'difflab-db'
import { verifySandboxCallbackHeaders, type SandboxCallbackPayload } from 'sandbox'
import { createAppLogger, type ILogLayer } from 'utils/logx'
import { getWebRuntime } from '../runtime.js'
import { WebhookUnauthorizedError } from '../webhooks/adapter.js'
import { getSandboxEventsBroker, type SandboxEventsBroker } from './events.js'

// Constants -------------------------------------------------------------------
const DEFAULT_CALLBACK_SECRET = 'difflab-dev-sandbox-callback-secret'

// Types -----------------------------------------------------------------------
/** Injectable dependencies for `SandboxCallbackService`. */
export type SandboxCallbackServiceOptions = {
  readonly db?: DifflabDb
  readonly signingSecret?: string
  readonly eventsBroker?: SandboxEventsBroker
  readonly env?: NodeJS.ProcessEnv
  readonly logger?: ILogLayer
}

/** Result returned by `POST /api/integrations/sandbox/callback`. */
export type SandboxCallbackResult = {
  readonly ok: true
  readonly flowRunId: string
  readonly jobId: string
  readonly status: FlowRunStatus
}

// API -------------------------------------------------------------------------
/**
 * Verifies raw-byte `standardwebhooks` (`MIT`) callbacks from `apps/difflab-sandbox-api`,
 * idempotently upserts `flow_runs`, `flow_run_model_usage`, and `metrics_rollups`,
 * and triggers Postgres `NOTIFY` for browser SSE routes.
 */
export class SandboxCallbackService {
  private readonly injectedDb?: DifflabDb
  private readonly signingSecret: string
  private readonly eventsBroker: SandboxEventsBroker
  private readonly logger: ILogLayer

  constructor(options: SandboxCallbackServiceOptions = {}) {
    const env = options.env ?? process.env
    this.injectedDb = options.db
    this.signingSecret =
      options.signingSecret ??
      env.SANDBOX_CALLBACK_SIGNING_SECRET?.trim() ??
      DEFAULT_CALLBACK_SECRET
    this.eventsBroker = options.eventsBroker ?? getSandboxEventsBroker()
    this.logger = options.logger ?? createAppLogger(['difflab', 'web', 'api', 'sandbox-callback'])
  }

  /** Verify signature on raw bytes, upsert `flow_runs` + Metrics idempotently, and notify SSE subscribers. */
  async handleCallback(rawBody: Buffer, headers: Headers): Promise<SandboxCallbackResult> {
    const valid = verifySandboxCallbackHeaders(rawBody, headers, this.signingSecret)
    if (!valid) {
      throw new WebhookUnauthorizedError('Invalid standardwebhooks sandbox callback signature')
    }

    let payload: SandboxCallbackPayload
    try {
      payload = JSON.parse(rawBody.toString('utf8')) as SandboxCallbackPayload
    } catch {
      throw new WebhookUnauthorizedError('Malformed sandbox callback JSON payload')
    }

    if (!payload.organizationId || !payload.jobId || !payload.flowRunId || !payload.flowName) {
      throw new WebhookUnauthorizedError('Incomplete sandbox callback payload')
    }

    const db = this.injectedDb ?? (await getWebRuntime().getDb())
    const mappedStatus = mapJobStatusToFlowRunStatus(payload.status)
    const nowIso = payload.timestamp || new Date().toISOString()
    const isTerminal = mappedStatus !== 'running'

    const modelUsage = (payload.usage?.modelUsage ?? []).map((entry) => ({
      harness: entry.harness ?? 'sandbox',
      model: entry.model,
      tokensInput: entry.tokensInput ?? 0,
      tokensOutput: entry.tokensOutput ?? 0,
      tokensCached: entry.tokensCached ?? 0,
      costUsdMicros: entry.costUsdMicros ?? 0,
      calls: 1,
    }))

    await db.metrics.recordFlowRuns(payload.organizationId, [
      {
        id: payload.flowRunId,
        workspaceId: payload.workspaceId ?? null,
        workspaceKey: payload.workspaceKey,
        repoSlug: payload.repoSlug ?? null,
        executorType: 'bot',
        executorId: `bot_${payload.organizationId}`,
        ownerType: payload.targetUserId ? 'user' : 'team',
        ownerUserId: payload.targetUserId ?? null,
        attributedUserId: payload.targetUserId ?? null,
        parentFlowRunId: payload.parentFlowRunId ?? null,
        flowName: payload.flowName,
        status: mappedStatus,
        branchName: payload.branchName ?? null,
        externalPrRef: payload.externalRef ?? null,
        durationMs: payload.usage?.durationMs ?? null,
        tokensInput: payload.usage?.tokensInput ?? null,
        tokensOutput: payload.usage?.tokensOutput ?? null,
        tokensCached: payload.usage?.tokensCached ?? null,
        costUsdMicros: payload.usage?.costUsdMicros ?? null,
        modelUsage: modelUsage.length > 0 ? modelUsage : undefined,
        environment: payload.environment ?? null,
        runtimeKind: payload.runtimeKind ?? null,
        currentPhase: payload.currentPhase ?? null,
        logTail: payload.logTail ?? null,
        dispatchJobId: payload.jobId,
        metricsJson: {
          ...payload.metadata,
          jobKind: payload.jobKind,
          exitCode: payload.exitCode,
          ...(payload.errorMessage ? { errorMessage: payload.errorMessage } : {}),
        },
        startedAt: nowIso,
        endedAt: isTerminal ? nowIso : null,
      },
    ])

    const sseData = {
      event: payload.event,
      jobId: payload.jobId,
      flowRunId: payload.flowRunId,
      workspaceKey: payload.workspaceKey,
      flowName: payload.flowName,
      status: payload.status,
      flowRunStatus: mappedStatus,
      environment: payload.environment,
      runtimeKind: payload.runtimeKind,
      runnerId: payload.runnerId,
      sandboxId: payload.sandboxId,
      currentPhase: payload.currentPhase,
      exitCode: payload.exitCode,
      errorMessage: payload.errorMessage,
      logTail: payload.logTail,
      requestId: payload.requestId,
      timestamp: nowIso,
    }

    await Promise.all([
      this.eventsBroker.publish({
        topic: 'flows',
        organizationId: payload.organizationId,
        event: payload.event,
        data: sseData,
      }),
      this.eventsBroker.publish({
        topic: 'sandboxes',
        organizationId: payload.organizationId,
        event: payload.event,
        data: sseData,
      }),
    ])

    this.logger
      .withMetadata({
        organization_id: payload.organizationId,
        job_id: payload.jobId,
        flow_run_id: payload.flowRunId,
        callback_event: payload.event,
        status: payload.status,
        current_phase: payload.currentPhase,
        request_id: payload.requestId,
      })
      .info('Processed signed sandbox callback')

    return {
      ok: true,
      flowRunId: payload.flowRunId,
      jobId: payload.jobId,
      status: mappedStatus,
    }
  }
}

// Helpers ---------------------------------------------------------------------
function mapJobStatusToFlowRunStatus(status: SandboxCallbackPayload['status']): FlowRunStatus {
  if (status === 'completed') return 'succeeded'
  if (status === 'failed' || status === 'interrupted') return 'failed'
  if (status === 'canceled') return 'cancelled'
  return 'running'
}
