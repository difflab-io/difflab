import { SignJWT, jwtVerify } from 'jose'

// Constants -------------------------------------------------------------------
const RUNNER_JWT_ISSUER = 'difflab-sandbox-runner'
const JOB_SYNC_JWT_ISSUER = 'difflab-job-sync'
const JWT_AUDIENCE = 'difflab-api'
const DEFAULT_RUNNER_TOKEN_TTL_SECONDS = 60 * 60 * 24
const DEFAULT_JOB_SYNC_TOKEN_TTL_SECONDS = 60 * 15

// Types -----------------------------------------------------------------------
/** Claims input used to mint a sandbox-scoped runner JWT (`DIFFLAB_RUNNER_TOKEN`). */
export type SandboxRunnerTokenInput = {
  readonly organizationId: string
  readonly sandboxId: string
  readonly userId?: string | null
  readonly ttlSeconds?: number
}

/** Claims input used to mint a short-lived per-job artifact sync JWT. */
export type JobSyncTokenInput = {
  readonly organizationId: string
  readonly userId: string
  readonly workspaceKey: string
  readonly jobId: string
  readonly ttlSeconds?: number
}

/** Signed JWT paired with its ISO expiration timestamp. */
export type SignedScopedToken = {
  readonly token: string
  readonly expiresAt: string
}

/** Verified claims extracted from a `sandbox_runner` JWT. */
export type VerifiedSandboxRunnerClaims = {
  readonly scope: 'sandbox_runner'
  readonly organizationId: string
  readonly sandboxId: string
  readonly userId: string | null
}

/** Verified claims extracted from a per-job `job_sync` JWT. */
export type VerifiedJobSyncClaims = {
  readonly scope: 'job_sync'
  readonly organizationId: string
  readonly userId: string
  readonly workspaceKey: string
  readonly jobId: string
}

// API -------------------------------------------------------------------------
/** Sign a sandbox-scoped HS256 JWT restricted strictly to `/api/sandboxes/runners/*`. */
export async function signSandboxRunnerToken(
  input: SandboxRunnerTokenInput,
  secret: string,
): Promise<SignedScopedToken> {
  const ttlSeconds = input.ttlSeconds ?? DEFAULT_RUNNER_TOKEN_TTL_SECONDS
  const nowSeconds = Math.floor(Date.now() / 1000)
  const expSeconds = nowSeconds + ttlSeconds
  const key = new TextEncoder().encode(secret)

  const token = await new SignJWT({
    scope: 'sandbox_runner',
    org: input.organizationId,
    sandboxId: input.sandboxId,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(input.userId ?? `sandbox:${input.sandboxId}`)
    .setIssuer(RUNNER_JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .setIssuedAt(nowSeconds)
    .setExpirationTime(expSeconds)
    .sign(key)

  return {
    token,
    expiresAt: new Date(expSeconds * 1000).toISOString(),
  }
}

/** Verify a `sandbox_runner` HS256 JWT and return its claims, or `null` if invalid or wrong issuer. */
export async function verifySandboxRunnerToken(
  token: string,
  secret: string,
): Promise<VerifiedSandboxRunnerClaims | null> {
  if (!token || !secret) return null
  try {
    const key = new TextEncoder().encode(secret)
    const { payload } = await jwtVerify(token, key, {
      issuer: RUNNER_JWT_ISSUER,
      audience: JWT_AUDIENCE,
      algorithms: ['HS256'],
    })
    if (payload.scope !== 'sandbox_runner') return null
    const organizationId = typeof payload.org === 'string' ? payload.org.trim() : ''
    const sandboxId = typeof payload.sandboxId === 'string' ? payload.sandboxId.trim() : ''
    if (!organizationId || !sandboxId) return null
    const rawSub = typeof payload.sub === 'string' ? payload.sub.trim() : ''
    const userId = rawSub && !rawSub.startsWith('sandbox:') ? rawSub : null
    return {
      scope: 'sandbox_runner',
      organizationId,
      sandboxId,
      userId,
    }
  } catch {
    return null
  }
}

/** Sign a short-lived per-job HS256 JWT restricted strictly to `/api/workspaces/:workspaceKey/sync/*`. */
export async function signJobSyncToken(
  input: JobSyncTokenInput,
  secret: string,
): Promise<SignedScopedToken> {
  const ttlSeconds = input.ttlSeconds ?? DEFAULT_JOB_SYNC_TOKEN_TTL_SECONDS
  const nowSeconds = Math.floor(Date.now() / 1000)
  const expSeconds = nowSeconds + ttlSeconds
  const key = new TextEncoder().encode(secret)

  const token = await new SignJWT({
    scope: 'job_sync',
    org: input.organizationId,
    workspaceKey: input.workspaceKey.toUpperCase(),
    jobId: input.jobId,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(input.userId)
    .setIssuer(JOB_SYNC_JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .setIssuedAt(nowSeconds)
    .setExpirationTime(expSeconds)
    .sign(key)

  return {
    token,
    expiresAt: new Date(expSeconds * 1000).toISOString(),
  }
}

/** Verify a per-job `job_sync` HS256 JWT and return its claims, or `null` if invalid or wrong issuer. */
export async function verifyJobSyncToken(
  token: string,
  secret: string,
): Promise<VerifiedJobSyncClaims | null> {
  if (!token || !secret) return null
  try {
    const key = new TextEncoder().encode(secret)
    const { payload } = await jwtVerify(token, key, {
      issuer: JOB_SYNC_JWT_ISSUER,
      audience: JWT_AUDIENCE,
      algorithms: ['HS256'],
    })
    if (payload.scope !== 'job_sync') return null
    const organizationId = typeof payload.org === 'string' ? payload.org.trim() : ''
    const userId = typeof payload.sub === 'string' ? payload.sub.trim() : ''
    const workspaceKey =
      typeof payload.workspaceKey === 'string' ? payload.workspaceKey.trim().toUpperCase() : ''
    const jobId = typeof payload.jobId === 'string' ? payload.jobId.trim() : ''
    if (!organizationId || !userId || !workspaceKey || !jobId) return null
    return {
      scope: 'job_sync',
      organizationId,
      userId,
      workspaceKey,
      jobId,
    }
  } catch {
    return null
  }
}

/** Resolve the HS256 signing secret used for runner and job-sync tokens across local, token, and OIDC modes. */
export function resolveRunnerJwtSecret(
  env: NodeJS.ProcessEnv = process.env,
  fallbackSecret?: string,
): string {
  return (
    env.SANDBOX_RUNNER_JWT_SECRET?.trim() ||
    env.SESSION_SECRET?.trim() ||
    fallbackSecret?.trim() ||
    env.DIFFLAB_API_TOKEN?.trim() ||
    'difflab-local-runner-secret'
  )
}
