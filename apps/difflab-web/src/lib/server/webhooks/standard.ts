import { createHash } from 'node:crypto'
import { signSandboxCallbackHeaders, verifySandboxCallbackHeaders } from 'sandbox'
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

// API -------------------------------------------------------------------------
/**
 * Generic Standard Webhooks adapter (`standardwebhooks`, MIT; spec Apache-2.0)
 * verifying `webhook-id`, `webhook-timestamp`, and `webhook-signature` on raw bytes.
 */
export const standardWebhookAdapter = defineWebhookAdapter({
  provider: 'standard',
  signatureHeader: 'webhook-signature',

  async verifySignature(rawBody: Buffer, headers: Headers, secret: string): Promise<boolean> {
    return verifySandboxCallbackHeaders(rawBody, headers, secret)
  },

  async signPayload(rawBody: Buffer, secret: string): Promise<string> {
    return signSandboxCallbackHeaders(rawBody, secret)['webhook-signature']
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
