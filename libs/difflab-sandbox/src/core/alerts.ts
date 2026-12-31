import { createLibLogger, type ILogLayer } from 'utils/logx'

// Constants -------------------------------------------------------------------
const fallbackLogger = createLibLogger(['difflab', 'sandbox', 'alerts'])

// Types -----------------------------------------------------------------------
/** Canonical failure event names shared across `difflab-web` Cloud Logging alerts. */
export type CanonicalFailureEvent =
  | 'sandbox.acquire_failed'
  | 'sandbox.job_failed'
  | 'sandbox.job_fenced'
  | 'webhook.dispatch_failed'
  | 'webhook.outbox_exhausted'

/** Structured alert payload posted to optional `DIFFLAB_ALERT_WEBHOOK_URL`. */
export type AlertNotificationPayload = {
  readonly event: CanonicalFailureEvent
  readonly service: 'difflab-web'
  readonly severity: 'ERROR' | 'WARNING'
  readonly message: string
  readonly requestId?: string | null
  readonly organizationId?: string | null
  readonly metadata?: Record<string, unknown>
  readonly timestamp: string
}

// API -------------------------------------------------------------------------
/**
 * Log a canonical structured failure event via `logx.ts` and optionally dispatch a non-blocking
 * JSON POST to `DIFFLAB_ALERT_WEBHOOK_URL` when configured.
 */
export async function emitCanonicalFailureEvent(options: {
  readonly logger?: ILogLayer
  readonly event: CanonicalFailureEvent
  readonly service?: 'difflab-web'
  readonly severity?: 'ERROR' | 'WARNING'
  readonly message: string
  readonly requestId?: string | null
  readonly organizationId?: string | null
  readonly metadata?: Record<string, unknown>
  readonly alertWebhookUrl?: string | null
  readonly fetchImpl?: typeof fetch
}): Promise<void> {
  const service = options.service ?? 'difflab-web'
  const severity = options.severity ?? 'ERROR'
  const fields: Record<string, unknown> = {
    event: options.event,
    service,
    ...(options.requestId ? { request_id: options.requestId } : {}),
    ...(options.organizationId ? { organization_id: options.organizationId } : {}),
    ...options.metadata,
    error: options.message,
  }

  if (options.logger) {
    if (severity === 'WARNING') {
      options.logger.withMetadata(fields).warn(options.event)
    } else {
      options.logger.withMetadata(fields).error(options.event)
    }
  } else if (severity === 'WARNING') {
    fallbackLogger.warn('{event}: {error}', fields)
  } else {
    fallbackLogger.error('{event}: {error}', fields)
  }

  const webhookUrl =
    options.alertWebhookUrl?.trim() || process.env.DIFFLAB_ALERT_WEBHOOK_URL?.trim()
  if (!webhookUrl) return

  const payload: AlertNotificationPayload = {
    event: options.event,
    service,
    severity,
    message: options.message,
    requestId: options.requestId ?? null,
    organizationId: options.organizationId ?? null,
    metadata: options.metadata,
    timestamp: new Date().toISOString(),
  }

  const fetchFn = options.fetchImpl ?? fetch
  try {
    await fetchFn(webhookUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(options.requestId ? { 'x-request-id': options.requestId } : {}),
      },
      body: JSON.stringify({
        ...payload,
        text: `[${payload.service}] ${payload.event}: ${payload.message}`,
      }),
      signal: AbortSignal.timeout(5_000),
    })
  } catch {
    // Alert notifications must never crash primary request or job paths.
  }
}
