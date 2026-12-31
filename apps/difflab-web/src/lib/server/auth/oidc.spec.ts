import { createHash } from 'node:crypto'
import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test'
import { loadDifflabConfig } from 'difflab-config'
import { DifflabDb } from 'difflab-db'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import pg from 'pg'
import { extractCookiePair } from 'utils/netx'
import { DifflabWebAuthError } from '../../../errors.js'
import { ensureWebStartupReady, getWebRuntime, resetWebRuntime } from '../runtime.js'
import { createAuthProvider, signCliSessionToken, verifyCliSessionToken } from './index.js'

// Setup -----------------------------------------------------------------------
const cleanups: Array<() => Promise<void> | void> = []
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Tests -----------------------------------------------------------------------
describe('when authenticating requests in difflab-web', () => {
  describe('given a mock OIDC discovery and JWKS server without a database', () => {
    it('should complete PKCE login, issue an encrypted HttpOnly cookie, resolve the OIDC claims, and clear on logout', async () => {
      // Arrange
      const idp = await startMockOidcServer()
      const config = loadDifflabConfig({
        env: {
          DIFFLAB_AUTH_PROVIDER: 'oidc',
          OIDC_ISSUER_URL: idp.issuerUrl,
          OIDC_CLIENT_ID: 'difflab-web',
          OIDC_CLIENT_SECRET: 'oidc-test-secret',
          SESSION_SECRET: 'test-session-secret-at-least-32-bytes',
        },
      })
      const auth = createAuthProvider(config)

      // Act
      const sessionCookieHeader = await completeOidcSignIn(auth, idp, {
        email: 'alice@example.com',
        emailVerified: true,
        name: 'Alice',
        sub: 'user-123',
      })
      const session = await auth.resolveRequest(
        new Request('http://127.0.0.1:3000/api/health', {
          headers: { cookie: sessionCookieHeader },
        }),
      )

      // Assert: stateless cookie carries issuer, sub, and emailVerified without adopting IdP sub as users.id
      expect(session).toEqual({
        userId: null,
        oidcIssuer: idp.issuerUrl,
        oidcSub: 'user-123',
        emailVerified: true,
        email: 'alice@example.com',
        name: 'Alice',
        organizationId: 'default',
        via: 'session',
      })

      // Assert: a fresh provider instance resolves the same session claims
      const coldStartAuth = createAuthProvider(config)
      const coldStartSession = await coldStartAuth.resolveRequest(
        new Request('http://127.0.0.1:3000/api/health', {
          headers: { cookie: sessionCookieHeader },
        }),
      )
      expect(coldStartSession).toEqual(session)

      // Act: logout clears Better Auth session cookies
      const logoutResp = await auth.betterAuth!.handler(
        new Request('http://127.0.0.1:3000/api/auth/sign-out', {
          method: 'POST',
          headers: {
            cookie: sessionCookieHeader,
            origin: 'http://127.0.0.1:3000',
          },
        }),
      )
      expect(logoutResp.status).toBe(200)
      const clearedCookies = logoutResp.headers.getSetCookie()
      expect(
        clearedCookies.some(
          (c) => c.includes('better-auth.session_data=') && c.includes('Max-Age=0'),
        ),
      ).toBe(true)
    })

    it('should reject callback when state mismatches without setting a session cookie', async () => {
      // Arrange
      const idp = await startMockOidcServer()
      const config = loadDifflabConfig({
        env: {
          DIFFLAB_AUTH_PROVIDER: 'oidc',
          OIDC_ISSUER_URL: idp.issuerUrl,
          OIDC_CLIENT_ID: 'difflab-web',
          OIDC_CLIENT_SECRET: 'oidc-test-secret',
          SESSION_SECRET: 'test-session-secret-at-least-32-bytes',
        },
      })
      const auth = createAuthProvider(config)
      const loginResp = await auth.betterAuth!.handler(
        new Request('http://127.0.0.1:3000/api/auth/sign-in/social', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: 'http://127.0.0.1:3000',
          },
          body: JSON.stringify({ provider: 'oidc', callbackURL: '/', disableRedirect: true }),
        }),
      )
      const txCookie = loginResp.headers.getSetCookie().map(extractCookiePair).join('; ')

      // Act
      const callbackResp = await auth.betterAuth!.handler(
        new Request('http://127.0.0.1:3000/api/auth/callback/oidc?code=bad&state=wrong-state', {
          headers: { cookie: txCookie },
        }),
      )

      // Assert
      expect(callbackResp.status).toBe(302)
      expect(callbackResp.headers.get('location') ?? '').toContain('error=')
      expect(
        callbackResp.headers.getSetCookie().some((c) => c.includes('better-auth.session_data=')),
      ).toBe(false)
    })

    it('should sign and verify stateless CLI session JWTs via SESSION_SECRET alongside browser cookies', async () => {
      // Arrange
      const idp = await startMockOidcServer()
      const sessionSecret = 'test-session-secret-at-least-32-bytes'
      const config = loadDifflabConfig({
        env: {
          DIFFLAB_AUTH_PROVIDER: 'oidc',
          OIDC_ISSUER_URL: idp.issuerUrl,
          OIDC_CLIENT_ID: 'difflab-web',
          OIDC_CLIENT_SECRET: 'oidc-test-secret',
          SESSION_SECRET: sessionSecret,
        },
      })
      const auth = createAuthProvider(config)

      // Act
      const signed = await signCliSessionToken(
        {
          userId: 'user-cli-1',
          organizationId: 'org-cli-1',
          email: 'alice@example.com',
          name: 'Alice',
        },
        sessionSecret,
      )
      const verified = await verifyCliSessionToken(signed.token, sessionSecret)
      const wrongSecret = await verifyCliSessionToken(
        signed.token,
        'wrong-secret-at-least-32-bytes!!',
      )
      const resolved = await auth.resolveRequest(
        new Request('http://127.0.0.1:3000/api/workspaces', {
          headers: { authorization: `Bearer ${signed.token}` },
        }),
      )

      // Assert
      expect(verified).toEqual({
        userId: 'user-cli-1',
        organizationId: 'org-cli-1',
        email: 'alice@example.com',
        name: 'Alice',
      })
      expect(wrongSecret).toBeNull()
      expect(resolved).toEqual({
        userId: 'user-cli-1',
        email: 'alice@example.com',
        name: 'Alice',
        organizationId: 'org-cli-1',
        via: 'session',
      })
    })
  })

  describe('given PostgreSQL with OIDC identity decoupling', () => {
    const sessionSecret = 'pg-oidc-ejection-test-secret-32-bytes'
    const uuidSubFromIssuerA = '11111111-1111-4111-8111-111111111111'
    const uuidSubFromIssuerB = '22222222-2222-4222-8222-222222222222'
    const unverifiedSubFromIssuerB = '33333333-3333-4333-8333-333333333333'

    let connectionString: string
    let issuerA: Awaited<ReturnType<typeof startMockOidcServer>>
    let issuerB: Awaited<ReturnType<typeof startMockOidcServer>>
    let internalUserId: string
    let orgId: string
    let stopPostgres: () => Promise<void>

    beforeAll(async () => {
      const pgDb = await startPostgresDatabase()
      connectionString = pgDb.connectionString
      stopPostgres = pgDb.stop
      issuerA = await startMockOidcServer({ autoCleanup: false })
      issuerB = await startMockOidcServer({ autoCleanup: false })

      await resetWebRuntime()
      const runtimeA = getWebRuntime({
        DATABASE_URL: connectionString,
        DIFFLAB_AUTH_PROVIDER: 'oidc',
        OIDC_ISSUER_URL: issuerA.issuerUrl,
        OIDC_CLIENT_ID: 'difflab-web',
        OIDC_CLIENT_SECRET: 'secret-a',
        SESSION_SECRET: sessionSecret,
      })
      const cookieA = await completeOidcSignIn(runtimeA.authProvider, issuerA, {
        email: 'ada@difflab.io',
        emailVerified: true,
        name: 'Ada Lovelace',
        sub: uuidSubFromIssuerA,
      })
      const sessionA = await runtimeA.authProvider.resolveRequest(
        new Request('http://127.0.0.1:3000/api/health', {
          headers: { cookie: cookieA },
        }),
      )
      internalUserId = sessionA!.userId!
      const db = await runtimeA.getDb()
      const created = await db.organizations.createOrganization({
        slug: 'difflab-core',
        name: 'Difflab Core',
        ownerUserId: internalUserId,
      })
      orgId = created.organization.id
    })

    afterAll(async () => {
      await resetWebRuntime()
      issuerA?.stop()
      issuerB?.stop()
      await stopPostgres?.()
    })

    it('when signing in with a UUID-formatted IdP subject, then it assigns a distinct internal users.id UUID', () => {
      expect(UUID_REGEX.test(internalUserId)).toBe(true)
      expect(internalUserId).not.toBe(uuidSubFromIssuerA)
    })

    it('when cutting over to a new issuer with a verified email, then it re-links to the same user and preserves org access', async () => {
      // Arrange
      await resetWebRuntime()
      const runtimeB = getWebRuntime({
        DATABASE_URL: connectionString,
        DIFFLAB_AUTH_PROVIDER: 'oidc',
        OIDC_ISSUER_URL: issuerB.issuerUrl,
        OIDC_CLIENT_ID: 'difflab-web',
        OIDC_CLIENT_SECRET: 'secret-b',
        SESSION_SECRET: sessionSecret,
      })
      const cookieB = await completeOidcSignIn(runtimeB.authProvider, issuerB, {
        email: 'ADA@DIFFLAB.IO',
        emailVerified: true,
        name: 'Ada Lovelace',
        sub: uuidSubFromIssuerB,
      })

      // Act
      const sessionB = await runtimeB.authProvider.resolveRequest(
        new Request('http://127.0.0.1:3000/api/workspaces', {
          headers: { cookie: cookieB, 'x-difflab-org': 'difflab-core' },
        }),
      )

      // Assert
      expect(sessionB?.userId).toBe(internalUserId)
      expect(sessionB?.userId).not.toBe(uuidSubFromIssuerB)
      expect(sessionB?.organizationId).toBe(orgId)
    })

    it('when an unlinked subject presents an existing email unverified, then it rejects with 403 without adding a link', async () => {
      // Arrange
      await resetWebRuntime()
      const runtimeB = getWebRuntime({
        DATABASE_URL: connectionString,
        DIFFLAB_AUTH_PROVIDER: 'oidc',
        OIDC_ISSUER_URL: issuerB.issuerUrl,
        OIDC_CLIENT_ID: 'difflab-web',
        OIDC_CLIENT_SECRET: 'secret-b',
        SESSION_SECRET: sessionSecret,
      })
      const unverifiedCookie = await completeOidcSignIn(runtimeB.authProvider, issuerB, {
        email: 'ada@difflab.io',
        emailVerified: false,
        name: 'Spoofed Ada',
        sub: unverifiedSubFromIssuerB,
      })

      // Act
      let rejectedError: unknown = null
      try {
        await runtimeB.authProvider.resolveRequest(
          new Request('http://127.0.0.1:3000/api/health', {
            headers: { cookie: unverifiedCookie },
          }),
        )
      } catch (error) {
        rejectedError = error
      }

      // Assert
      expect(rejectedError).toBeInstanceOf(DifflabWebAuthError)
      expect((rejectedError as DifflabWebAuthError).status).toBe(403)

      const pool = new pg.Pool({ connectionString })
      try {
        const oidcRows = await pool.query<{ oidc_sub: string }>(
          'SELECT oidc_sub FROM user_oidc_identities ORDER BY linked_at ASC',
        )
        expect(oidcRows.rows.map((r) => r.oidc_sub)).toEqual([
          uuidSubFromIssuerA,
          uuidSubFromIssuerB,
        ])
      } finally {
        await pool.end()
      }
    })
  })

  describe('given local loopback auth and cloud mode guardrails', () => {
    it('resolves loopback requests in DIFFLAB_MODE=local and rejects non-loopback hosts', async () => {
      const config = loadDifflabConfig({
        env: { DIFFLAB_MODE: 'local', DIFFLAB_AUTH_PROVIDER: 'local' },
      })
      const auth = createAuthProvider(config)
      const loopback = await auth.resolveRequest(new Request('http://127.0.0.1:4878/api/health'))
      const remote = await auth.resolveRequest(new Request('https://app.difflab.io/api/health'))
      expect(loopback).toEqual({
        userId: null,
        email: null,
        name: 'Local Developer',
        organizationId: 'local',
        via: 'loopback',
      })
      expect(remote).toBeNull()
    })

    it('rejects DIFFLAB_AUTH_PROVIDER=local when DIFFLAB_MODE=cloud', async () => {
      await resetWebRuntime()
      await expect(
        ensureWebStartupReady({
          DIFFLAB_MODE: 'cloud',
          DATABASE_URL: 'postgres://postgres@127.0.0.1:5432/postgres',
          DIFFLAB_AUTH_PROVIDER: 'local',
        }),
      ).rejects.toThrow(/DIFFLAB_AUTH_PROVIDER=local is not permitted/)
    })
  })
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  await resetWebRuntime()
  while (cleanups.length > 0) {
    const fn = cleanups.pop()
    await fn?.()
  }
})

// Helpers ---------------------------------------------------------------------
async function startPostgresDatabase(): Promise<{
  connectionString: string
  stop: () => Promise<void>
}> {
  const pglite = new PGlite()
  await pglite.waitReady
  const server = new PGLiteSocketServer({
    db: pglite,
    host: '127.0.0.1',
    port: 0,
    maxConnections: 15,
  })
  await server.start()
  const connectionString = `postgres://postgres@${server.getServerConn()}/postgres`
  await DifflabDb.migrate({ dialect: 'postgres', connectionString })
  return {
    connectionString,
    stop: async () => {
      await server.stop()
      await pglite.close()
    },
  }
}

async function completeOidcSignIn(
  auth: ReturnType<typeof createAuthProvider>,
  idp: Awaited<ReturnType<typeof startMockOidcServer>>,
  identity: { email: string; emailVerified: boolean; name: string; sub: string },
): Promise<string> {
  const loginResp = await auth.betterAuth!.handler(
    new Request('http://127.0.0.1:3000/api/auth/sign-in/social', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'http://127.0.0.1:3000',
      },
      body: JSON.stringify({ provider: 'oidc', callbackURL: '/', disableRedirect: true }),
    }),
  )
  expect(loginResp.status).toBe(200)
  const loginPayload = (await loginResp.json()) as { url: string }
  const authorizeUrl = new URL(loginPayload.url)
  const txSetCookies = loginResp.headers.getSetCookie()
  expect(txSetCookies.some((c) => c.toLowerCase().includes('httponly'))).toBe(true)
  const txCookieHeader = txSetCookies.map(extractCookiePair).join('; ')

  const code = idp.issueCode({
    nonce: authorizeUrl.searchParams.get('nonce')!,
    codeChallenge: authorizeUrl.searchParams.get('code_challenge')!,
    email: identity.email,
    emailVerified: identity.emailVerified,
    name: identity.name,
    sub: identity.sub,
  })
  const callbackUrl = new URL('http://127.0.0.1:3000/api/auth/callback/oidc')
  callbackUrl.searchParams.set('code', code)
  callbackUrl.searchParams.set('state', authorizeUrl.searchParams.get('state')!)

  const callbackResp = await auth.betterAuth!.handler(
    new Request(callbackUrl, {
      headers: { cookie: txCookieHeader },
    }),
  )
  expect(callbackResp.status).toBe(302)
  expect(callbackResp.headers.get('location')).toBe('/')
  const setCookies = callbackResp.headers.getSetCookie()
  expect(setCookies.some((c) => c.includes('better-auth.session_data='))).toBe(true)
  expect(setCookies.every((c) => c.toLowerCase().includes('httponly'))).toBe(true)
  return setCookies.map(extractCookiePair).join('; ')
}

async function startMockOidcServer(options: { autoCleanup?: boolean } = {}) {
  const { publicKey, privateKey } = await generateKeyPair('RS256')
  const jwk = await exportJWK(publicKey)
  jwk.kid = 'test-key-1'
  jwk.alg = 'RS256'
  jwk.use = 'sig'

  const issuedCodes = new Map<
    string,
    {
      nonce: string
      codeChallenge: string
      email: string
      emailVerified: boolean
      name: string
      sub: string
    }
  >()

  let issuerUrl = ''
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const url = new URL(req.url)
      if (url.pathname === '/.well-known/openid-configuration') {
        return Response.json({
          issuer: issuerUrl,
          authorization_endpoint: `${issuerUrl}/authorize`,
          token_endpoint: `${issuerUrl}/token`,
          jwks_uri: `${issuerUrl}/jwks`,
          end_session_endpoint: `${issuerUrl}/logout`,
          response_types_supported: ['code'],
          subject_types_supported: ['public'],
          id_token_signing_alg_values_supported: ['RS256'],
          code_challenge_methods_supported: ['S256'],
        })
      }
      if (url.pathname === '/jwks') {
        return Response.json({ keys: [jwk] })
      }
      if (url.pathname === '/token' && req.method === 'POST') {
        const body = new URLSearchParams(await req.text())
        const code = body.get('code') ?? ''
        const verifier = body.get('code_verifier') ?? ''
        const record = issuedCodes.get(code)
        if (!record) {
          return Response.json({ error: 'invalid_grant' }, { status: 400 })
        }
        const computedChallenge = createHash('sha256').update(verifier).digest('base64url')
        if (computedChallenge !== record.codeChallenge) {
          return Response.json({ error: 'invalid_grant' }, { status: 400 })
        }
        issuedCodes.delete(code)
        const idToken = await new SignJWT({
          sub: record.sub,
          email: record.email,
          email_verified: record.emailVerified,
          name: record.name,
          nonce: record.nonce,
        })
          .setProtectedHeader({ alg: 'RS256', kid: 'test-key-1' })
          .setIssuer(issuerUrl)
          .setAudience('difflab-web')
          .setIssuedAt()
          .setExpirationTime('5m')
          .sign(privateKey)
        return Response.json({
          access_token: 'mock-access-token',
          token_type: 'Bearer',
          id_token: idToken,
          expires_in: 300,
        })
      }
      return new Response('Not found', { status: 404 })
    },
  })
  issuerUrl = `http://127.0.0.1:${server.port}`
  if (options.autoCleanup !== false) {
    cleanups.push(() => server.stop(true))
  }

  return {
    issuerUrl,
    stop: () => server.stop(true),
    issueCode(entry: {
      nonce: string
      codeChallenge: string
      email: string
      emailVerified: boolean
      name: string
      sub: string
    }): string {
      const code = `code-${crypto.randomUUID()}`
      issuedCodes.set(code, entry)
      return code
    },
  }
}
