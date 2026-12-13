import { createHash } from 'node:crypto'
import { verifyHmacSha256Hex, type NormalizedWebhookEvent, type WebhookAdapter } from './adapter.js'

// Constants -------------------------------------------------------------------
const MAX_TIMESTAMP_DRIFT_MS = 60_000

// Types -----------------------------------------------------------------------
type LinearActor = {
  id?: string
  name?: string
  displayName?: string
  email?: string
}

type LinearWebhookPayload = {
  action?: string
  type?: string
  organizationId?: string
  webhookId?: string
  webhookTimestamp?: number
  url?: string
  actor?: LinearActor
  data?: {
    id?: string
    identifier?: string
    title?: string
    description?: string
    body?: string
    creator?: LinearActor
    assignee?: LinearActor
    state?: { name?: string }
    labels?: Array<{ name?: string }>
    issue?: {
      id?: string
      identifier?: string
      title?: string
    }
  }
}

// API -------------------------------------------------------------------------
/** Linear webhook adapter verifying `Linear-Signature` and the 60-second `webhookTimestamp` replay window. */
export class LinearWebhookAdapter implements WebhookAdapter {
  readonly provider = 'linear' as const

  verifySignature(
    rawBody: Buffer,
    headers: Headers,
    secret: string,
    nowMs: number = Date.now(),
  ): boolean {
    const signature = headers.get('linear-signature')?.trim()
    if (!signature) return false
    if (!verifyHmacSha256Hex(rawBody, signature, secret)) {
      return false
    }
    let payload: LinearWebhookPayload
    try {
      payload = JSON.parse(rawBody.toString('utf8')) as LinearWebhookPayload
    } catch {
      return false
    }
    if (
      typeof payload.webhookTimestamp !== 'number' ||
      !Number.isFinite(payload.webhookTimestamp)
    ) {
      return false
    }
    const drift = Math.abs(nowMs - payload.webhookTimestamp)
    return drift <= MAX_TIMESTAMP_DRIFT_MS
  }

  parseEvent(rawBody: Buffer, headers: Headers): NormalizedWebhookEvent {
    const payload = JSON.parse(rawBody.toString('utf8')) as LinearWebhookPayload
    const typeName = (payload.type ?? 'unknown').trim().toLowerCase()
    const action = (payload.action ?? 'event').trim().toLowerCase()
    const isPing = typeName === 'ping' || action === 'ping'
    const eventType = isPing ? 'linear.ping' : `linear.${typeName}.${action}`

    const deliveryKey =
      headers.get('linear-delivery')?.trim() ||
      (payload.webhookId && payload.webhookTimestamp
        ? `${payload.webhookId}:${payload.webhookTimestamp}:${payload.data?.id ?? action}`
        : createHash('sha256').update(rawBody).digest('hex').slice(0, 32))

    const identifier = payload.data?.identifier ?? payload.data?.issue?.identifier ?? null
    const externalRef = identifier ?? payload.url ?? null
    const labels = (payload.data?.labels ?? [])
      .map((entry) => entry.name?.trim())
      .filter((name): name is string => Boolean(name))

    let prompt: string | null = null
    if (typeName === 'issue' && payload.data) {
      prompt =
        `Implement ${identifier ?? payload.data.id ?? 'issue'}: ${payload.data.title ?? ''}`.trim()
    } else if (typeName === 'comment' && payload.data) {
      prompt = `Address Linear comment on ${identifier ?? ''}: ${payload.data.body ?? ''}`.trim()
    }

    const actor = payload.actor ?? payload.data?.assignee ?? payload.data?.creator
    const handle = actor?.displayName?.trim() || actor?.name?.trim() || null
    const externalAuthor =
      actor && (actor.id || handle || actor.email)
        ? {
            provider: 'linear' as const,
            externalUserId: actor.id?.trim() || null,
            externalHandle: handle,
            verifiedEmail: actor.email?.trim().toLowerCase() || null,
          }
        : null

    return {
      provider: 'linear',
      deliveryKey,
      eventType,
      isPing,
      externalAccountId: payload.organizationId?.trim() || null,
      externalRef,
      externalAuthor,
      repoSlug: null,
      repoUrl: null,
      prompt,
      attributes: {
        labels,
        stateName: payload.data?.state?.name,
      },
    }
  }
}
