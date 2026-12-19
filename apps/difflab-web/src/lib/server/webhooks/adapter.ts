import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto'
import type { WebhookProvider } from 'difflab-db'

// Constants -------------------------------------------------------------------
const AES_ALGORITHM = 'aes-256-gcm'
const IV_BYTES = 12
const AUTH_TAG_BYTES = 16
const FALLBACK_DEV_ENCRYPTION_KEY = 'difflab-local-dev-webhook-encryption-key'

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
  verifySignature(rawBody: Buffer, headers: Headers, secret: string, nowMs?: number): boolean
  parseEvent(rawBody: Buffer, headers: Headers): NormalizedWebhookEvent
}

// API -------------------------------------------------------------------------
/** Compute a lowercase hex HMAC-SHA256 digest of raw payload bytes. */
export function computeHmacSha256Hex(rawBody: Buffer, secret: string): string {
  return createHmac('sha256', secret).update(rawBody).digest('hex')
}

/** Verify a hex HMAC-SHA256 signature against `rawBody` in constant time. */
export function verifyHmacSha256Hex(rawBody: Buffer, providedHex: string, secret: string): boolean {
  if (!secret || !providedHex) return false
  const expected = computeHmacSha256Hex(rawBody, secret)
  const expectedBuf = Buffer.from(expected, 'utf8')
  const providedBuf = Buffer.from(providedHex.trim().toLowerCase(), 'utf8')
  if (expectedBuf.length !== providedBuf.length) return false
  return timingSafeEqual(expectedBuf, providedBuf)
}

/** Encrypt a webhook signing secret at rest with AES-256-GCM using `DIFFLAB_ENCRYPTION_KEY`. */
export function encryptWebhookSecret(
  plaintext: string,
  encryptionKey: string = resolveWebhookEncryptionKey(),
): string {
  const key = deriveAesKey(encryptionKey)
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv(AES_ALGORITHM, key, iv)
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const authTag = cipher.getAuthTag()
  return Buffer.concat([iv, authTag, encrypted]).toString('base64')
}

/** Decrypt an AES-256-GCM encrypted webhook signing secret. */
export function decryptWebhookSecret(
  ciphertextBase64: string,
  encryptionKey: string = resolveWebhookEncryptionKey(),
): string {
  const key = deriveAesKey(encryptionKey)
  const packed = Buffer.from(ciphertextBase64, 'base64')
  const iv = packed.subarray(0, IV_BYTES)
  const authTag = packed.subarray(IV_BYTES, IV_BYTES + AUTH_TAG_BYTES)
  const encrypted = packed.subarray(IV_BYTES + AUTH_TAG_BYTES)
  const decipher = createDecipheriv(AES_ALGORITHM, key, iv)
  decipher.setAuthTag(authTag)
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8')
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
function deriveAesKey(rawKey: string): Buffer {
  return createHash('sha256').update(rawKey, 'utf8').digest()
}
