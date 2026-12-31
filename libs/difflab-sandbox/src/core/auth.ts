import { SignJWT, jwtVerify } from 'jose'
import { SandboxAuthError } from '../errors.js'

// Constants -------------------------------------------------------------------
const RUNNER_JWT_ISSUER = 'difflab-sandbox-runner'
const RUNNER_JWT_AUDIENCE = 'difflab-web'
const DEFAULT_RUNNER_JWT_TTL_SECONDS = 60 * 60 * 24

// Types -----------------------------------------------------------------------
/** Verified claims for an outbound local or remote runner JWT. */
export type VerifiedRunnerClaims = {
  readonly scope: 'sandbox_runner'
  readonly organizationId: string
  readonly userId: string | null
  readonly sandboxId: string | null
  readonly environment: 'local' | 'remote'
}

// API -------------------------------------------------------------------------
/** Sign an HS256 runner JWT scoped strictly to outbound `difflab-web` runner endpoints. */
export async function signSandboxRunnerToken(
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
    throw new SandboxAuthError('SANDBOX_RUNNER_JWT_SECRET must be configured')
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

/** Verify an outbound runner JWT, returning `null` when invalid or expired. */
export async function verifySandboxRunnerToken(
  token: string,
  secret: string,
): Promise<VerifiedRunnerClaims | null> {
  if (!token.trim() || !secret.trim()) return null
  try {
    const { payload } = await jwtVerify(token, new TextEncoder().encode(secret), {
      issuer: RUNNER_JWT_ISSUER,
      audience: RUNNER_JWT_AUDIENCE,
      algorithms: ['HS256'],
    })
    if (payload.scope !== 'sandbox_runner') return null
    const organizationId = typeof payload.org === 'string' ? payload.org.trim() : ''
    const environment = payload.env === 'local' || payload.env === 'remote' ? payload.env : null
    if (!organizationId || !environment) return null
    const sandboxId =
      typeof payload.sandboxId === 'string' && payload.sandboxId.trim()
        ? payload.sandboxId.trim()
        : null
    const sub = typeof payload.sub === 'string' ? payload.sub.trim() : ''
    const userId = environment === 'local' ? sub || null : null
    if (environment === 'local' && !userId) return null
    return {
      scope: 'sandbox_runner',
      organizationId,
      userId,
      sandboxId,
      environment,
    }
  } catch {
    return null
  }
}
