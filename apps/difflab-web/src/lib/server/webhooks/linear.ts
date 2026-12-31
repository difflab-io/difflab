import { createHash } from 'node:crypto'
import { LINEAR_WEBHOOK_SIGNATURE_HEADER, LinearWebhookClient } from '@linear/sdk/webhooks'
import { sign as signHmacSha256 } from '@octokit/webhooks-methods'
import {
  defineWebhookAdapter,
  detectBotOriginMarker,
  type NormalizedWebhookEvent,
} from './adapter.js'

// Types -----------------------------------------------------------------------
type LinearActor = {
  id?: string
  type?: string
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
    branchName?: string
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
      branchName?: string
      title?: string
    }
  }
}

// API -------------------------------------------------------------------------
/** Linear webhook adapter verifying `Linear-Signature` and replay timestamps via `@linear/sdk/webhooks`. */
export const linearWebhookAdapter = defineWebhookAdapter({
  provider: 'linear',
  signatureHeader: LINEAR_WEBHOOK_SIGNATURE_HEADER,

  async verifySignature(rawBody: Buffer, headers: Headers, secret: string): Promise<boolean> {
    const signature = headers.get(LINEAR_WEBHOOK_SIGNATURE_HEADER)?.trim()
    if (!secret || !signature) return false
    try {
      return new LinearWebhookClient(secret).verify(rawBody, signature)
    } catch {
      return false
    }
  },

  async signPayload(rawBody: Buffer, secret: string): Promise<string> {
    const sig = await signHmacSha256(secret, rawBody.toString('utf8'))
    return sig.replace(/^sha256=/, '')
  },

  parseEvent(rawBody: Buffer, headers: Headers): NormalizedWebhookEvent {
    const payload = JSON.parse(rawBody.toString('utf8')) as LinearWebhookPayload
    const typeName = (payload.type ?? 'unknown').trim().toLowerCase()
    const action = (payload.action ?? 'event').trim().toLowerCase()
    const isPing = typeName === 'ping' || action === 'ping'
    const eventType = isPing ? 'linear.ping' : `linear.${typeName}.${action}`
    const identifier = payload.data?.identifier ?? payload.data?.issue?.identifier ?? null
    const labels = extractLinearLabels(payload.data)
    const explicitBranch =
      payload.data?.branchName?.trim() || payload.data?.issue?.branchName?.trim() || null
    const isFix = labels.some((label) => /\b(bug|fix|hotfix)\b/i.test(label))
    const branchName =
      explicitBranch ||
      (identifier ? `${isFix ? 'fix' : 'feature'}/${identifier.toLowerCase()}` : null)

    const author = extractLinearAuthor(payload)
    const actorType = payload.actor?.type?.toLowerCase() ?? ''
    const actorName = (payload.actor?.displayName ?? payload.actor?.name ?? '').toLowerCase()
    const isBotActor =
      actorType === 'application' ||
      actorType === 'integration' ||
      actorType === 'bot' ||
      actorName.includes('difflab')
    const hasOriginMarker = detectBotOriginMarker(
      [payload.data?.body, payload.data?.description],
      headers,
    )

    return {
      provider: 'linear',
      deliveryKey: resolveLinearDeliveryKey(rawBody, headers, payload, action),
      eventType,
      isPing,
      externalAccountId: payload.organizationId?.trim() || null,
      externalRef: identifier ?? payload.url ?? null,
      actorRef: author?.externalHandle ? `linear:${author.externalHandle}` : null,
      isBotActor,
      hasOriginMarker,
      externalAuthor: author,
      repoSlug: null,
      repoUrl: null,
      branchName,
      prompt: buildLinearPrompt(typeName, identifier, payload.data),
      attributes: {
        labels,
        stateName: payload.data?.state?.name,
      },
    }
  },
})

// Helpers ---------------------------------------------------------------------
function resolveLinearDeliveryKey(
  rawBody: Buffer,
  headers: Headers,
  payload: LinearWebhookPayload,
  action: string,
): string {
  const headerKey = headers.get('linear-delivery')?.trim()
  if (headerKey) return headerKey
  if (payload.webhookId && payload.webhookTimestamp) {
    return `${payload.webhookId}:${payload.webhookTimestamp}:${payload.data?.id ?? action}`
  }
  return createHash('sha256').update(rawBody).digest('hex').slice(0, 32)
}

function extractLinearLabels(data: LinearWebhookPayload['data']): string[] {
  return (data?.labels ?? [])
    .map((entry) => entry.name?.trim())
    .filter((name): name is string => Boolean(name))
}

function buildLinearPrompt(
  typeName: string,
  identifier: string | null,
  data: LinearWebhookPayload['data'],
): string | null {
  if (!data) return null
  if (typeName === 'issue') {
    return `Implement ${identifier ?? data.id ?? 'issue'}: ${data.title ?? ''}`.trim()
  }
  if (typeName === 'comment') {
    return `Address Linear comment on ${identifier ?? ''}: ${data.body ?? ''}`.trim()
  }
  return null
}

function extractLinearAuthor(
  payload: LinearWebhookPayload,
): NormalizedWebhookEvent['externalAuthor'] {
  const actor = payload.actor ?? payload.data?.assignee ?? payload.data?.creator
  if (!actor) return null
  const handle = actor.displayName?.trim() || actor.name?.trim() || null
  if (!actor.id && !handle && !actor.email) return null
  return {
    provider: 'linear',
    externalUserId: actor.id?.trim() || null,
    externalHandle: handle,
    verifiedEmail: actor.email?.trim().toLowerCase() || null,
  }
}
