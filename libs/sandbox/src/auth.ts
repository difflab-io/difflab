import { createHash, randomUUID } from 'node:crypto'
import { SignJWT, jwtVerify } from 'jose'
import { Webhook } from 'standardwebhooks'
import { SandboxAuthError } from './errors.js'

// Constants -------------------------------------------------------------------
const SERVICE_JWT_ISSUER = 'difflab-web'
const SERVICE_JWT_AUDIENCE = 'difflab-sandbox-api'
const RUNNER_JWT_ISSUER = 'difflab-sandbox-runner'
const RUNNER_JWT_AUDIENCE = 'difflab-sandbox-api'
const DEFAULT_SERVICE_JWT_TTL_SECONDS = 300
const DEFAULT_RUNNER_JWT_TTL_SECONDS = 60 * 60 * 24

// Types -----------------------------------------------------------------------
/** Verified claims for a short-lived `difflab-web` -> `difflab-sandbox-api` service JWT. */
export type VerifiedSandboxServiceClaims = {
  readonly scope: 'sandbox_service'
  readonly organizationId: string | null
  readonly subject: string
}

/** Verified claims for an outbound local or remote runner JWT. */
export type VerifiedConnectRunnerClaims = {
  readonly scope: 'sandbox_runner'
  readonly organizationId: string
  readonly userId: string | null
  readonly sandboxId: string | null
  readonly environment: 'local' | 'remote'
}

/** Signed Standard Webhooks headers (`webhook-id`, `webhook-timestamp`, `webhook-signature`). */
export type StandardWebhookHeaders = {
  readonly 'webhook-id': string
  readonly 'webhook-timestamp': string
  readonly 'webhook-signature': string
}

// API -------------------------------------------------------------------------
/** Sign a short-lived HS256 service JWT used by `difflab-web` when calling `difflab-sandbox-api`. */
export async function signSandboxServiceToken(
  input: {
    readonly organizationId?: string | null
    readonly subject?: string
    readonly ttlSeconds?: number
  },
  secret: string,
): Promise<string> {
  if (!secret.trim()) {
    throw new SandboxAuthError('SANDBOX_SERVICE_JWT_SECRET must be configured')
  }
  const now = Math.floor(Date.now() / 1000)
  const exp = now + (input.ttlSeconds ?? DEFAULT_SERVICE_JWT_TTL_SECONDS)
  return await new SignJWT({
    scope: 'sandbox_service',
    ...(input.organizationId ? { org: input.organizationId } : {}),
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(input.subject ?? 'difflab-web')
    .setIssuer(SERVICE_JWT_ISSUER)
    .setAudience(SERVICE_JWT_AUDIENCE)
    .setIssuedAt(now)
    .setExpirationTime(exp)
    .sign(new TextEncoder().encode(secret))
}

/** Verify a `difflab-web` -> `difflab-sandbox-api` service JWT, returning `null` when invalid. */
export async function verifySandboxServiceToken(
  token: string,
  secret: string,
): Promise<VerifiedSandboxServiceClaims | null> {
  if (!token.trim() || !secret.trim()) return null
  try {
    const { payload } = await jwtVerify(token, new TextEncoder().encode(secret), {
      issuer: SERVICE_JWT_ISSUER,
      audience: SERVICE_JWT_AUDIENCE,
      algorithms: ['HS256'],
    })
    if (payload.scope !== 'sandbox_service') return null
    const organizationId =
      typeof payload.org === 'string' && payload.org.trim() ? payload.org.trim() : null
    const subject =
      typeof payload.sub === 'string' && payload.sub.trim() ? payload.sub.trim() : 'difflab-web'
    return { scope: 'sandbox_service', organizationId, subject }
  } catch {
    return null
  }
}

/** Sign an HS256 runner JWT scoped strictly to `sandbox.v1.RunnerService` outbound calls. */
export async function signConnectRunnerToken(
  input: {
    readonly organizationId: string
    readonly environment: 'local' | 'remote'
    readonly userId?: string | null
    readonly sandboxId?: string | null
    readonly ttlSeconds?: number
  },
  secret: string,
): Promise<string> {
  if (!secret.trim()) {
    throw new SandboxAuthError('SANDBOX_SERVICE_JWT_SECRET must be configured')
  }
  if (input.environment === 'local' && !input.userId?.trim()) {
    throw new SandboxAuthError('Local runner token requires a non-empty userId')
  }
  const now = Math.floor(Date.now() / 1000)
  const exp = now + (input.ttlSeconds ?? DEFAULT_RUNNER_JWT_TTL_SECONDS)
  return await new SignJWT({
    scope: 'sandbox_runner',
    org: input.organizationId,
    env: input.environment,
    ...(input.sandboxId ? { sandboxId: input.sandboxId } : {}),
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(
      input.environment === 'local'
        ? input.userId!.trim()
        : `sandbox:${input.sandboxId ?? 'remote'}`,
    )
    .setIssuer(RUNNER_JWT_ISSUER)
    .setAudience(RUNNER_JWT_AUDIENCE)
    .setIssuedAt(now)
    .setExpirationTime(exp)
    .sign(new TextEncoder().encode(secret))
}

/** Verify a `sandbox_runner` HS256 JWT, returning `null` when invalid or expired. */
export async function verifyConnectRunnerToken(
  token: string,
  secret: string,
): Promise<VerifiedConnectRunnerClaims | null> {
  if (!token.trim() || !secret.trim()) return null
  try {
    const { payload } = await jwtVerify(token, new TextEncoder().encode(secret), {
      issuer: RUNNER_JWT_ISSUER,
      audience: RUNNER_JWT_AUDIENCE,
      algorithms: ['HS256'],
    })
    if (payload.scope !== 'sandbox_runner') return null
    const organizationId = typeof payload.org === 'string' ? payload.org.trim() : ''
    if (!organizationId) return null
    const env = payload.env === 'local' ? 'local' : 'remote'
    const rawSub = typeof payload.sub === 'string' ? payload.sub.trim() : ''
    const userId = env === 'local' && rawSub && !rawSub.startsWith('sandbox:') ? rawSub : null
    if (env === 'local' && !userId) return null
    const sandboxId =
      typeof payload.sandboxId === 'string' && payload.sandboxId.trim()
        ? payload.sandboxId.trim()
        : null
    return {
      scope: 'sandbox_runner',
      organizationId,
      userId,
      sandboxId,
      environment: env,
    }
  } catch {
    return null
  }
}

/**
 * Normalize an arbitrary secret string into a valid `standardwebhooks` base64 `whsec_` secret.
 * Existing `whsec_` secrets are passed through directly so callers can supply Standard Webhooks keys verbatim.
 */
export function normalizeStandardWebhookSecret(secret: string): string {
  const trimmed = secret.trim()
  if (trimmed.startsWith('whsec_')) {
    return trimmed
  }
  const digest = createHash('sha256').update(trimmed, 'utf8').digest('base64')
  return `whsec_${digest}`
}

/** Produce Standard Webhooks (`MIT`) signature headers for raw callback bytes. */
export function signSandboxCallbackHeaders(
  rawBody: string | Buffer,
  secret: string,
  options: { readonly msgId?: string; readonly timestamp?: Date } = {},
): StandardWebhookHeaders {
  const wh = new Webhook(normalizeStandardWebhookSecret(secret))
  const msgId = options.msgId ?? `msg_${randomUUID().replaceAll('-', '')}`
  const timestamp = options.timestamp ?? new Date()
  const payload = typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8')
  const signature = wh.sign(msgId, timestamp, payload)
  return {
    'webhook-id': msgId,
    'webhook-timestamp': String(Math.floor(timestamp.getTime() / 1000)),
    'webhook-signature': signature,
  }
}

/** Verify raw-byte Standard Webhooks (`MIT`) signature and replay window, returning `true` only when authentic. */
export function verifySandboxCallbackHeaders(
  rawBody: string | Buffer,
  headers: Headers | Record<string, string | undefined>,
  secret: string,
): boolean {
  if (!secret.trim()) return false
  const record = toHeaderRecord(headers)
  if (!record['webhook-id'] || !record['webhook-timestamp'] || !record['webhook-signature']) {
    return false
  }
  try {
    const wh = new Webhook(normalizeStandardWebhookSecret(secret))
    const payload = typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8')
    wh.verify(payload, record)
    return true
  } catch {
    return false
  }
}

// Helpers ---------------------------------------------------------------------
function toHeaderRecord(
  headers: Headers | Record<string, string | undefined>,
): Record<string, string> {
  const result: Record<string, string> = {}
  if (headers instanceof Headers) {
    headers.forEach((value, key) => {
      result[key.toLowerCase()] = value
    })
    return result
  }
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value === 'string') {
      result[key.toLowerCase()] = value
    }
  }
  return result
}
