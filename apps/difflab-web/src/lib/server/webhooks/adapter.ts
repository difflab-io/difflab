import { createHash } from 'node:crypto'
import type { WebhookProvider } from 'difflab-db'
import { CompactEncrypt, compactDecrypt } from 'jose'

// Constants -------------------------------------------------------------------
const FALLBACK_DEV_ENCRYPTION_KEY = 'difflab-local-dev-webhook-encryption-key'
const TEXT_ENCODER = new TextEncoder()
const TEXT_DECODER = new TextDecoder()
const MAX_SUMMARY_PROMPT_CHARS = 500

/** Hidden origin marker placed in Difflab-authored comments/PR bodies to stop bot echo loops. */
export const BOT_ORIGIN_MARKER = 'X-Difflab-Bot-Origin'
const BOT_ORIGIN_HTML_MARKER = '<!-- difflab-bot-origin -->'

// Types -----------------------------------------------------------------------
/** Error thrown when an inbound webhook fails cryptographic signature or replay verification (HTTP 401). */
export class WebhookUnauthorizedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WebhookUnauthorizedError'
  }
}

/** External author identity extracted from a GitHub, Linear, or Standard webhook payload for attribution. */
export type NormalizedWebhookAuthor = {
  readonly provider: WebhookProvider
  readonly externalUserId: string | null
  readonly externalHandle: string | null
  readonly verifiedEmail: string | null
}

/** Normalized event parsed from a verified GitHub, Linear, or Standard webhook delivery. */
export type NormalizedWebhookEvent = {
  readonly provider: WebhookProvider
  readonly deliveryKey: string
  readonly eventType: string
  readonly isPing: boolean
  readonly externalAccountId: string | null
  readonly externalRef: string | null
  readonly actorRef?: string | null
  readonly isBotActor?: boolean
  readonly hasOriginMarker?: boolean
  readonly externalAuthor?: NormalizedWebhookAuthor | null
  readonly repoSlug: string | null
  readonly repoUrl: string | null
  readonly branchName?: string | null
  readonly prompt: string | null
  readonly attributes: {
    readonly repo?: string
    readonly draft?: boolean
    readonly reviewState?: string
    readonly labels?: readonly string[]
    readonly stateName?: string
  }
}

/** Bounded, secret-stripped metadata stored in `webhook_deliveries.payload_summary_json` for UI audit and replay. */
export type RedactedWebhookPayloadSummary = {
  readonly provider: WebhookProvider
  readonly eventType: string
  readonly externalRef: string | null
  readonly actorRef: string | null
  readonly repoSlug: string | null
  readonly repoUrl: string | null
  readonly branchName: string | null
  readonly prompt: string | null
  readonly attributes: NormalizedWebhookEvent['attributes']
  readonly externalAuthor: NormalizedWebhookAuthor | null
}

/** Declarative rule filter criteria stored in `webhook_trigger_rules.filter_json`. */
export type WebhookRuleFilter = {
  readonly repo?: string
  readonly draft?: boolean
  readonly reviewState?: string
  readonly label?: string
  readonly stateName?: string
}

/** Pluggable inbound webhook provider contract (`github`, `linear`, `standard`, and future providers). */
export interface WebhookAdapter {
  readonly provider: WebhookProvider
  readonly signatureHeader: string
  verifySignature(rawBody: Buffer, headers: Headers, secret: string): Promise<boolean>
  signPayload(rawBody: Buffer, secret: string): Promise<string>
  parseEvent(rawBody: Buffer, headers: Headers): NormalizedWebhookEvent
}

// API -------------------------------------------------------------------------
/** Define a declarative Vite-style `WebhookAdapter`. */
export function defineWebhookAdapter(adapter: WebhookAdapter): WebhookAdapter {
  return adapter
}

/** Encrypt a webhook signing secret at rest as a compact JWE (`dir` + `A256GCM`) via `jose`. */
export async function encryptWebhookSecret(
  plaintext: string,
  encryptionKey: string = resolveWebhookEncryptionKey(),
): Promise<string> {
  return await new CompactEncrypt(TEXT_ENCODER.encode(plaintext))
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .encrypt(deriveEncryptionKey(encryptionKey))
}

/** Decrypt a `jose` compact JWE webhook signing secret encrypted by `encryptWebhookSecret`. */
export async function decryptWebhookSecret(
  ciphertextJwe: string,
  encryptionKey: string = resolveWebhookEncryptionKey(),
): Promise<string> {
  const { plaintext } = await compactDecrypt(ciphertextJwe, deriveEncryptionKey(encryptionKey))
  return TEXT_DECODER.decode(plaintext)
}

/** Resolve the encryption key used for stored webhook secrets (`DIFFLAB_ENCRYPTION_KEY`). */
export function resolveWebhookEncryptionKey(env: NodeJS.ProcessEnv = process.env): string {
  return (
    env.DIFFLAB_ENCRYPTION_KEY?.trim() || env.SESSION_SECRET?.trim() || FALLBACK_DEV_ENCRYPTION_KEY
  )
}

/** Detect Difflab's hidden bot-origin marker in payload text or request headers. */
export function detectBotOriginMarker(
  texts: readonly (string | null | undefined)[],
  headers?: Headers,
): boolean {
  if (headers?.get('x-difflab-bot-origin')?.trim()) {
    return true
  }
  for (const text of texts) {
    if (!text) continue
    if (text.includes(BOT_ORIGIN_MARKER) || text.includes(BOT_ORIGIN_HTML_MARKER)) {
      return true
    }
  }
  return false
}

/** Build a redacted, bounded summary safe to persist in `webhook_deliveries.payload_summary_json`. */
export function buildRedactedPayloadSummary(
  event: NormalizedWebhookEvent,
): RedactedWebhookPayloadSummary {
  return {
    provider: event.provider,
    eventType: event.eventType,
    externalRef: event.externalRef,
    actorRef: event.actorRef ?? null,
    repoSlug: event.repoSlug,
    repoUrl: event.repoUrl ? redactUrlCredentials(event.repoUrl) : null,
    branchName: event.branchName ?? null,
    prompt: event.prompt
      ? redactSensitiveText(event.prompt).slice(0, MAX_SUMMARY_PROMPT_CHARS)
      : null,
    attributes: {
      ...(event.attributes.repo ? { repo: event.attributes.repo } : {}),
      ...(typeof event.attributes.draft === 'boolean' ? { draft: event.attributes.draft } : {}),
      ...(event.attributes.reviewState ? { reviewState: event.attributes.reviewState } : {}),
      ...(event.attributes.labels ? { labels: event.attributes.labels.slice(0, 20) } : {}),
      ...(event.attributes.stateName ? { stateName: event.attributes.stateName } : {}),
    },
    externalAuthor: event.externalAuthor ?? null,
  }
}

/** Return true if a normalized webhook event satisfies an optional JSON trigger rule filter. */
export function matchesWebhookRuleFilter(
  filterJson: string | null,
  event: Pick<NormalizedWebhookEvent, 'attributes' | 'repoSlug'>,
): boolean {
  if (!filterJson?.trim()) return true
  let filter: WebhookRuleFilter
  try {
    filter = JSON.parse(filterJson) as WebhookRuleFilter
  } catch {
    return false
  }
  if (filter.repo && event.attributes.repo !== filter.repo && event.repoSlug !== filter.repo) {
    return false
  }
  if (typeof filter.draft === 'boolean' && event.attributes.draft !== filter.draft) {
    return false
  }
  if (
    filter.reviewState &&
    event.attributes.reviewState?.toLowerCase() !== filter.reviewState.toLowerCase()
  ) {
    return false
  }
  if (filter.label) {
    const labels = event.attributes.labels ?? []
    if (!labels.some((item) => item.toLowerCase() === filter.label!.toLowerCase())) {
      return false
    }
  }
  if (
    filter.stateName &&
    event.attributes.stateName?.toLowerCase() !== filter.stateName.toLowerCase()
  ) {
    return false
  }
  return true
}

// Helpers ---------------------------------------------------------------------
function deriveEncryptionKey(rawKey: string): Uint8Array {
  return new Uint8Array(createHash('sha256').update(rawKey, 'utf8').digest())
}

function redactUrlCredentials(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.username || parsed.password) {
      parsed.username = ''
      parsed.password = ''
    }
    return parsed.toString()
  } catch {
    return rawUrl
  }
}

function redactSensitiveText(text: string): string {
  return text
    .replace(/\b(ghp|gho|ghu|ghs|ghr|glpat|sk|whsec|lin_api)_[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]')
    .replace(/\bBearer\s+[A-Za-z0-9._-]{12,}\b/gi, 'Bearer [REDACTED]')
    .replace(/\b(token|secret|password|api[_-]?key)\s*[:=]\s*\S+/gi, '$1=[REDACTED]')
}
