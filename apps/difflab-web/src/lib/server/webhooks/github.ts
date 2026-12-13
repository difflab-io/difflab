import { createHash } from 'node:crypto'
import { verifyHmacSha256Hex, type NormalizedWebhookEvent, type WebhookAdapter } from './adapter.js'

// Types -----------------------------------------------------------------------
type GithubActor = {
  id?: number | string
  login?: string
  email?: string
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
    draft?: boolean
    html_url?: string
    user?: GithubActor
    labels?: Array<{ name?: string }>
  }
  review?: {
    state?: string
    body?: string
    user?: GithubActor
  }
  issue?: {
    number?: number
    title?: string
    html_url?: string
    user?: GithubActor
    labels?: Array<{ name?: string }>
  }
  comment?: {
    body?: string
    html_url?: string
    user?: GithubActor
  }
}

// API -------------------------------------------------------------------------
/** GitHub webhook adapter verifying `X-Hub-Signature-256` and normalizing ping, PR, review, and comment events. */
export class GithubWebhookAdapter implements WebhookAdapter {
  readonly provider = 'github' as const

  verifySignature(rawBody: Buffer, headers: Headers, secret: string): boolean {
    const header = headers.get('x-hub-signature-256')
    if (!header?.startsWith('sha256=')) return false
    return verifyHmacSha256Hex(rawBody, header.slice('sha256='.length), secret)
  }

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
    const repoSlug = fullName ? `github.com--${fullName.replace('/', '--')}` : null
    const repoUrl = payload.repository?.clone_url ?? payload.repository?.html_url ?? null
    const prNumber = payload.pull_request?.number ?? payload.issue?.number
    const externalRef =
      fullName && typeof prNumber === 'number'
        ? `${fullName}#${prNumber}`
        : (payload.pull_request?.html_url ?? payload.issue?.html_url ?? null)

    const labels = [...(payload.pull_request?.labels ?? []), ...(payload.issue?.labels ?? [])]
      .map((entry) => entry.name?.trim())
      .filter((name): name is string => Boolean(name))

    let prompt: string | null = null
    if (eventHeader === 'pull_request' && payload.pull_request) {
      prompt = `Review PR ${externalRef ?? ''}: ${payload.pull_request.title ?? ''}`.trim()
    } else if (eventHeader === 'pull_request_review' && payload.pull_request) {
      prompt =
        `Address review (${payload.review?.state ?? 'submitted'}) on PR ${externalRef ?? ''}: ${payload.review?.body ?? ''}`.trim()
    } else if (eventHeader === 'issue_comment' && payload.comment) {
      prompt = `Address comment on ${externalRef ?? ''}: ${payload.comment.body ?? ''}`.trim()
    }

    const actor =
      payload.pull_request?.user ??
      payload.review?.user ??
      payload.comment?.user ??
      payload.issue?.user ??
      payload.sender
    const externalAuthor =
      actor && (actor.id !== undefined || actor.login || actor.email)
        ? {
            provider: 'github' as const,
            externalUserId: actor.id !== undefined ? String(actor.id) : null,
            externalHandle: actor.login?.trim() || null,
            verifiedEmail: actor.email?.trim().toLowerCase() || null,
          }
        : null

    return {
      provider: 'github',
      deliveryKey: deliveryHeader,
      eventType,
      isPing,
      externalAccountId:
        payload.installation?.id !== undefined ? String(payload.installation.id) : null,
      externalRef,
      externalAuthor,
      repoSlug,
      repoUrl,
      prompt,
      attributes: {
        repo: fullName ?? undefined,
        draft: payload.pull_request?.draft,
        reviewState: payload.review?.state,
        labels,
      },
    }
  }
}
