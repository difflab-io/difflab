import { createHash } from 'node:crypto'
import type { WebhookProvider } from 'difflab-db'
import { CompactEncrypt, compactDecrypt } from 'jose'

// Constants -------------------------------------------------------------------
const FALLBACK_DEV_ENCRYPTION_KEY = 'difflab-local-dev-webhook-encryption-key'
const TEXT_ENCODER = new TextEncoder()
const TEXT_DECODER = new TextDecoder()

// Types -----------------------------------------------------------------------
/** Error thrown when an inbound webhook fails cryptographic signature or replay verification (HTTP 401). */
export class WebhookUnauthorizedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WebhookUnauthorizedError'
  }
}

/** External author identity extracted from a GitHub or Linear webhook payload for attribution. */
export type NormalizedWebhookAuthor = {
  readonly provider: WebhookProvider
  readonly externalUserId: string | null
  readonly externalHandle: string | null
  readonly verifiedEmail: string | null
}

/** Normalized event parsed from a verified GitHub or Linear webhook delivery. */
export type NormalizedWebhookEvent = {
  readonly provider: WebhookProvider
  readonly deliveryKey: string
  readonly eventType: string
  readonly isPing: boolean
  readonly externalAccountId: string | null
  readonly externalRef: string | null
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

/** Declarative rule filter criteria stored in `webhook_trigger_rules.filter_json`. */
export type WebhookRuleFilter = {
  readonly repo?: string
  readonly draft?: boolean
  readonly reviewState?: string
  readonly label?: string
  readonly stateName?: string
}

/** Pluggable inbound webhook provider contract (`github`, `linear`, and future providers). */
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

/** Return true if a normalized webhook event satisfies an optional JSON trigger rule filter. */
export function matchesWebhookRuleFilter(
  filterJson: string | null,
  event: NormalizedWebhookEvent,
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
