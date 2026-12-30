import { createHash } from 'node:crypto'
import { sign as signGithubWebhook, verify as verifyGithubWebhook } from '@octokit/webhooks-methods'
import type { User as OctokitUser } from '@octokit/webhooks-types'
import {
  defineWebhookAdapter,
  detectBotOriginMarker,
  type NormalizedWebhookEvent,
} from './adapter.js'

// Types -----------------------------------------------------------------------
type GithubActor = Partial<Pick<OctokitUser, 'id' | 'login' | 'type' | 'email'>> & {
  id?: number | string
  login?: string
  type?: string
  email?: string | null
}

type GithubWebhookPayload = {
  action?: string
  zen?: string
  installation?: { id?: number | string }
  sender?: GithubActor
  repository?: {
    full_name?: string
    clone_url?: string
    html_url?: string
  }
  pull_request?: {
    number?: number
    title?: string
    body?: string | null
    draft?: boolean
    html_url?: string
    head?: { ref?: string }
    user?: GithubActor
    labels?: Array<{ name?: string }>
  }
  review?: {
    state?: string
    body?: string | null
    user?: GithubActor
  }
  issue?: {
    number?: number
    title?: string
    body?: string | null
    html_url?: string
    user?: GithubActor
    labels?: Array<{ name?: string }>
  }
  comment?: {
    body?: string | null
    html_url?: string
    user?: GithubActor
  }
}

// API -------------------------------------------------------------------------
/** GitHub webhook adapter verifying `X-Hub-Signature-256` via `@octokit/webhooks-methods` and normalizing events. */
export const githubWebhookAdapter = defineWebhookAdapter({
  provider: 'github',
  signatureHeader: 'x-hub-signature-256',

  async verifySignature(rawBody: Buffer, headers: Headers, secret: string): Promise<boolean> {
    const header = headers.get('x-hub-signature-256')?.trim()
    if (!secret || !header) return false
    try {
      return await verifyGithubWebhook(secret, rawBody.toString('utf8'), header)
    } catch {
      return false
    }
  },

  async signPayload(rawBody: Buffer, secret: string): Promise<string> {
    return await signGithubWebhook(secret, rawBody.toString('utf8'))
  },

  parseEvent(rawBody: Buffer, headers: Headers): NormalizedWebhookEvent {
    const eventHeader = (headers.get('x-github-event') ?? 'unknown').trim().toLowerCase()
    const deliveryHeader =
      headers.get('x-github-delivery')?.trim() ||
      createHash('sha256').update(rawBody).digest('hex').slice(0, 32)
    const payload = JSON.parse(rawBody.toString('utf8')) as GithubWebhookPayload

    const action = payload.action?.trim().toLowerCase()
    const isPing = eventHeader === 'ping'
    const eventType = isPing
      ? 'github.ping'
      : action
        ? `github.${eventHeader}.${action}`
        : `github.${eventHeader}`

    const fullName = payload.repository?.full_name?.trim() || null
    const externalRef = resolveGithubExternalRef(fullName, payload)
    const sender = payload.sender
    const author = extractGithubAuthor(payload)
    const senderLogin = sender?.login?.trim() || author?.externalHandle || null
    const isBotActor =
      sender?.type === 'Bot' || Boolean(senderLogin && senderLogin.toLowerCase().endsWith('[bot]'))
    const hasOriginMarker = detectBotOriginMarker(
      [
        payload.comment?.body,
        payload.review?.body,
        payload.pull_request?.body,
        payload.issue?.body,
      ],
      headers,
    )

    return {
      provider: 'github',
      deliveryKey: deliveryHeader,
      eventType,
      isPing,
      externalAccountId:
        payload.installation?.id !== undefined ? String(payload.installation.id) : null,
      externalRef,
      actorRef: senderLogin ? `github:${senderLogin}` : null,
      isBotActor,
      hasOriginMarker,
      externalAuthor: author,
      repoSlug: fullName ? `github.com--${fullName.replace('/', '--')}` : null,
      repoUrl: payload.repository?.clone_url ?? payload.repository?.html_url ?? null,
      branchName: payload.pull_request?.head?.ref?.trim() || null,
      prompt: buildGithubPrompt(eventHeader, externalRef, payload),
      attributes: {
        repo: fullName ?? undefined,
        draft: payload.pull_request?.draft,
        reviewState: payload.review?.state,
        labels: extractGithubLabels(payload),
      },
    }
  },
})

// Helpers ---------------------------------------------------------------------
function resolveGithubExternalRef(
  fullName: string | null,
  payload: GithubWebhookPayload,
): string | null {
  const prNumber = payload.pull_request?.number ?? payload.issue?.number
  if (fullName && typeof prNumber === 'number') {
    return `${fullName}#${prNumber}`
  }
  return payload.pull_request?.html_url ?? payload.issue?.html_url ?? null
}

function extractGithubLabels(payload: GithubWebhookPayload): string[] {
  return [...(payload.pull_request?.labels ?? []), ...(payload.issue?.labels ?? [])]
    .map((entry) => entry.name?.trim())
    .filter((name): name is string => Boolean(name))
}

function buildGithubPrompt(
  eventHeader: string,
  externalRef: string | null,
  payload: GithubWebhookPayload,
): string | null {
  if (eventHeader === 'pull_request' && payload.pull_request) {
    return `Review PR ${externalRef ?? ''}: ${payload.pull_request.title ?? ''}`.trim()
  }
  if (eventHeader === 'pull_request_review' && payload.pull_request) {
    return `Address review (${payload.review?.state ?? 'submitted'}) on PR ${externalRef ?? ''}: ${payload.review?.body ?? ''}`.trim()
  }
  if (eventHeader === 'issue_comment' && payload.comment) {
    return `Address comment on ${externalRef ?? ''}: ${payload.comment.body ?? ''}`.trim()
  }
  return null
}

function extractGithubAuthor(
  payload: GithubWebhookPayload,
): NormalizedWebhookEvent['externalAuthor'] {
  const actor =
    payload.pull_request?.user ??
    payload.review?.user ??
    payload.comment?.user ??
    payload.issue?.user ??
    payload.sender
  if (!actor || (actor.id === undefined && !actor.login && !actor.email)) return null
  return {
    provider: 'github',
    externalUserId: actor.id !== undefined ? String(actor.id) : null,
    externalHandle: actor.login?.trim() || null,
    verifiedEmail: actor.email?.trim().toLowerCase() || null,
  }
}
