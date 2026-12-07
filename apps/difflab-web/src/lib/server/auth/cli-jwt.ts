import { SignJWT, jwtVerify } from 'jose'

// Constants -------------------------------------------------------------------
const CLI_JWT_ISSUER = 'difflab-cli-session'
const CLI_JWT_AUDIENCE = 'difflab-api'
const DEFAULT_CLI_JWT_TTL_SECONDS = 60 * 60 * 24 * 30

// Types -----------------------------------------------------------------------
/** Claims input used to mint a stateless CLI session JWT. */
export type CliSessionTokenInput = {
  readonly userId: string
  readonly organizationId: string
  readonly email?: string | null
  readonly name?: string | null
  readonly ttlSeconds?: number
}

/** Signed CLI session JWT and ISO expiration timestamp. */
export type SignedCliSessionToken = {
  readonly token: string
  readonly expiresAt: string
}

/** Verified identity claims extracted from a stateless CLI session JWT. */
export type VerifiedCliSessionClaims = {
  readonly userId: string
  readonly organizationId: string
  readonly email: string | null
  readonly name: string | null
}

// API -------------------------------------------------------------------------
/** Sign a stateless HS256 CLI session JWT using the server's `SESSION_SECRET`. */
export async function signCliSessionToken(
  input: CliSessionTokenInput,
  sessionSecret: string,
): Promise<SignedCliSessionToken> {
  const ttlSeconds = input.ttlSeconds ?? DEFAULT_CLI_JWT_TTL_SECONDS
  const nowSeconds = Math.floor(Date.now() / 1000)
  const expSeconds = nowSeconds + ttlSeconds
  const key = new TextEncoder().encode(sessionSecret)

  const token = await new SignJWT({
    org: input.organizationId,
    ...(input.email ? { email: input.email } : {}),
    ...(input.name ? { name: input.name } : {}),
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(input.userId)
    .setIssuer(CLI_JWT_ISSUER)
    .setAudience(CLI_JWT_AUDIENCE)
    .setIssuedAt(nowSeconds)
    .setExpirationTime(expSeconds)
    .sign(key)

  return {
    token,
    expiresAt: new Date(expSeconds * 1000).toISOString(),
  }
}

/** Verify a stateless HS256 CLI session JWT and return its identity claims, or `null` when invalid. */
export async function verifyCliSessionToken(
  token: string,
  sessionSecret: string,
): Promise<VerifiedCliSessionClaims | null> {
  if (!token || !sessionSecret) return null
  try {
    const key = new TextEncoder().encode(sessionSecret)
    const { payload } = await jwtVerify(token, key, {
      issuer: CLI_JWT_ISSUER,
      audience: CLI_JWT_AUDIENCE,
      algorithms: ['HS256'],
    })
    const userId = typeof payload.sub === 'string' && payload.sub.trim() ? payload.sub.trim() : null
    const organizationId =
      typeof payload.org === 'string' && payload.org.trim() ? payload.org.trim() : null
    if (!userId || !organizationId) return null
    return {
      userId,
      organizationId,
      email: typeof payload.email === 'string' ? payload.email : null,
      name: typeof payload.name === 'string' ? payload.name : null,
    }
  } catch {
    return null
  }
}
