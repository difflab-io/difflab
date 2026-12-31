import { createHash, randomUUID } from 'node:crypto'
import { Webhook } from 'standardwebhooks'
import {
  defineWebhookAdapter,
  detectBotOriginMarker,
  type NormalizedWebhookEvent,
} from './adapter.js'

// Types -----------------------------------------------------------------------
type StandardWebhookActor = {
  id?: string
  handle?: string
  email?: string
  type?: string
}

type StandardWebhookPayload = {
  type?: string
  event?: string
  externalRef?: string
  repo?: string
  repoUrl?: string
  branchName?: string
  prompt?: string
  body?: string
  labels?: string[]
  stateName?: string
  actor?: StandardWebhookActor
  data?: {
    externalRef?: string
    repo?: string
    repoUrl?: string
    branchName?: string
    prompt?: string
    body?: string
    labels?: string[]
    stateName?: string
    actor?: StandardWebhookActor
  }
}

/** Standard Webhooks signed header tuple (`webhook-id`, `webhook-timestamp`, `webhook-signature`). */
export type StandardWebhookHeaders = {
  readonly 'webhook-id': string
  readonly 'webhook-timestamp': string
  readonly 'webhook-signature': string
}

// API -------------------------------------------------------------------------
/** Normalize any arbitrary string secret into Standard Webhooks `whsec_<base64>` format. */
export function normalizeStandardWebhookSecret(secret: string): string {
  const trimmed = secret.trim()
  if (trimmed.startsWith('whsec_')) return trimmed
  const digest = createHash('sha256').update(trimmed).digest('base64')
  return `whsec_${digest}`
}

/** Sign raw payload bytes with `standardwebhooks` (`MIT`), returning all three Standard Webhooks headers. */
export function signStandardWebhookHeaders(
  rawBody: Buffer | string,
  secret: string,
  options?: { readonly msgId?: string; readonly timestamp?: Date },
): StandardWebhookHeaders {
  const wh = new Webhook(normalizeStandardWebhookSecret(secret))
  const msgId = options?.msgId?.trim() || `msg_${randomUUID().replaceAll('-', '')}`
  const timestamp = options?.timestamp ?? new Date()
  const payload = typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8')
  const signature = wh.sign(msgId, timestamp, payload)
  return {
    'webhook-id': msgId,
    'webhook-timestamp': String(Math.floor(timestamp.getTime() / 1000)),
    'webhook-signature': signature,
  }
}

/** Verify raw payload bytes against Standard Webhooks headers using `standardwebhooks`. */
export function verifyStandardWebhookHeaders(
  rawBody: Buffer | string,
  headers: Headers | Record<string, string | undefined>,
  secret: string,
): boolean {
  if (!secret.trim()) return false
  const get = (key: string): string | undefined => {
    if (headers instanceof Headers) return headers.get(key)?.trim() || undefined
    const direct = headers[key] ?? headers[key.toLowerCase()]
    return typeof direct === 'string' ? direct.trim() || undefined : undefined
  }
  const webhookId = get('webhook-id')
  const webhookTimestamp = get('webhook-timestamp')
  const webhookSignature = get('webhook-signature')
  if (!webhookId || !webhookTimestamp || !webhookSignature) return false
  try {
    const wh = new Webhook(normalizeStandardWebhookSecret(secret))
    const payload = typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8')
    wh.verify(payload, {
      'webhook-id': webhookId,
      'webhook-timestamp': webhookTimestamp,
      'webhook-signature': webhookSignature,
    })
    return true
  } catch {
    return false
  }
}

/**
 * Generic Standard Webhooks adapter (`standardwebhooks`, MIT; spec Apache-2.0)
 * verifying `webhook-id`, `webhook-timestamp`, and `webhook-signature` on raw bytes.
 */
export const standardWebhookAdapter = defineWebhookAdapter({
  provider: 'standard',
  signatureHeader: 'webhook-signature',

  async verifySignature(rawBody: Buffer, headers: Headers, secret: string): Promise<boolean> {
    return verifyStandardWebhookHeaders(rawBody, headers, secret)
  },

  async signPayload(rawBody: Buffer, secret: string): Promise<string> {
    return signStandardWebhookHeaders(rawBody, secret)['webhook-signature']
  },

  parseEvent(rawBody: Buffer, headers: Headers): NormalizedWebhookEvent {
    const payload = JSON.parse(rawBody.toString('utf8')) as StandardWebhookPayload
    const data = payload.data ?? {}
    const { eventType, isPing } = resolveStandardEventType(payload)
    const deliveryKey = resolveStandardDeliveryKey(rawBody, headers)
    const actorInfo = resolveStandardActor(payload.actor ?? data.actor)
    const hasOriginMarker = detectBotOriginMarker(
      [payload.body, data.body, payload.prompt, data.prompt],
      headers,
    )

    const repo = pickTrimmed(payload.repo, data.repo)
    const labels = (payload.labels ?? data.labels ?? []).map((s) => s.trim()).filter(Boolean)

    return {
      provider: 'standard',
      deliveryKey,
      eventType,
      isPing,
      externalAccountId: null,
      externalRef: pickTrimmed(payload.externalRef, data.externalRef),
      actorRef: actorInfo.actorRef,
      isBotActor: actorInfo.isBotActor,
      hasOriginMarker,
      externalAuthor: actorInfo.externalAuthor,
      repoSlug: repo ? `standard--${repo.replaceAll('/', '--')}` : null,
      repoUrl: pickTrimmed(payload.repoUrl, data.repoUrl),
      branchName: pickTrimmed(payload.branchName, data.branchName),
      prompt: pickTrimmed(payload.prompt, data.prompt, payload.body, data.body),
      attributes: {
        repo: repo ?? undefined,
        labels,
        stateName: pickTrimmed(payload.stateName, data.stateName) ?? undefined,
      },
    }
  },
})

// Helpers ---------------------------------------------------------------------
function pickTrimmed(...values: Array<string | undefined>): string | null {
  for (const value of values) {
    const trimmed = value?.trim()
    if (trimmed) return trimmed
  }
  return null
}

function resolveStandardEventType(payload: StandardWebhookPayload): {
  readonly eventType: string
  readonly isPing: boolean
} {
  const rawType = (payload.type ?? payload.event ?? 'event').trim().toLowerCase()
  const isPing = rawType === 'ping' || rawType === 'standard.ping'
  if (isPing) return { eventType: 'standard.ping', isPing: true }
  const eventType = rawType.startsWith('standard.') ? rawType : `standard.${rawType}`
  return { eventType, isPing: false }
}

function resolveStandardDeliveryKey(rawBody: Buffer, headers: Headers): string {
  const headerId = headers.get('webhook-id')?.trim()
  if (headerId) return headerId
  return createHash('sha256').update(rawBody).digest('hex').slice(0, 32)
}

function resolveStandardActor(actor?: StandardWebhookActor): {
  readonly actorRef: string | null
  readonly isBotActor: boolean
  readonly externalAuthor: NormalizedWebhookEvent['externalAuthor']
} {
  const actorHandle = actor?.handle?.trim() || null
  const isBotActor =
    actor?.type?.toLowerCase() === 'bot' ||
    Boolean(actorHandle && actorHandle.toLowerCase().endsWith('[bot]'))
  const externalAuthor = actor
    ? {
        provider: 'standard' as const,
        externalUserId: actor.id?.trim() || null,
        externalHandle: actorHandle,
        verifiedEmail: actor.email?.trim().toLowerCase() || null,
      }
    : null
  return {
    actorRef: actorHandle ? `standard:${actorHandle}` : null,
    isBotActor,
    externalAuthor,
  }
}
