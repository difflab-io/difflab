import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test'
import { createDifflabClient, DifflabApiError } from 'difflab-client-ts'
import pg from 'pg'
import {
  signInWithMockOidc,
  startMockOidcServer,
  type MockOidcServer,
} from '../common/mock-oidc.js'
import {
  createE2EContext,
  isTcpPortListening,
  reserveFreePort,
  type E2ETestContext,
} from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
let activeCtx: E2ETestContext | null = null
const extraCleanups: Array<() => Promise<void> | void> = []

async function openContext(label: string): Promise<E2ETestContext> {
  const ctx = await createE2EContext('web', 'auth', label)
  activeCtx = ctx
  return ctx
}

// Tests -----------------------------------------------------------------------
describe('when starting difflab-web in cloud mode', () => {
  it('should exit nonzero before binding a TCP port given DIFFLAB_API_TOKEN is unset', async () => {
    // Arrange
    const ctx = await openContext(
      'when-starting-in-cloud-mode--exit-nonzero-given-missing-api-token',
    )
    const pgServer = await ctx.startPostgres()
    await ctx.runApiMigrate({ DATABASE_URL: pgServer.connectionString })
    const port = await reserveFreePort()

    // Act
    const failure = await ctx.startApiExpectingFailure({
      mode: 'cloud',
      port,
      env: {
        DATABASE_URL: pgServer.connectionString,
        DIFFLAB_API_TOKEN: undefined,
      },
    })

    // Assert
    expect(failure.exitCode).not.toBe(0)
    expect(failure.log).toContain('DIFFLAB_API_TOKEN')
    expect(await isTcpPortListening(port)).toBe(false)
  })
})

describe('when authenticating and scoping project API requests', () => {
  describe('given the service is in cloud mode', () => {
    it('should return 401 unauthenticated when the Bearer token is missing or mismatched', async () => {
      // Arrange
      const ctx = await openContext('cloud-mode--401-when-bearer-token-missing-or-mismatched')
      const pgServer = await ctx.startPostgres()
      await ctx.runApiMigrate({ DATABASE_URL: pgServer.connectionString })
      const server = await ctx.startApiServer({
        mode: 'cloud',
        env: {
          DATABASE_URL: pgServer.connectionString,
          DIFFLAB_API_TOKEN: 'secret-cloud-token',
        },
      })
      const missingTokenClient = createDifflabClient({
        mode: 'remote',
        apiUrl: server.apiUrl,
        organizationId: 'org-acme',
      })
      const wrongTokenClient = createDifflabClient({
        mode: 'remote',
        apiUrl: server.apiUrl,
        token: 'wrong-token',
        organizationId: 'org-acme',
      })

      // Act
      const missingErr = await captureApiError(async () =>
        missingTokenClient.unwrap(await missingTokenClient.raw.GET('/api/workspaces')),
      )
      const wrongErr = await captureApiError(async () =>
        wrongTokenClient.unwrap(await wrongTokenClient.raw.GET('/api/workspaces')),
      )
      const rawHttp = await fetch(`${server.apiUrl}/api/workspaces`, {
        headers: { 'x-difflab-org': 'org-acme' },
      })

      // Assert
      expect(missingErr.code).toBe('unauthenticated')
      expect(wrongErr.code).toBe('unauthenticated')
      expect(rawHttp.status).toBe(401)
    })

    it('should return 400 invalid_argument when x-difflab-org is missing', async () => {
      // Arrange
      const ctx = await openContext('cloud-mode--400-when-org-header-missing')
      const pgServer = await ctx.startPostgres()
      await ctx.runApiMigrate({ DATABASE_URL: pgServer.connectionString })
      const server = await ctx.startApiServer({
        mode: 'cloud',
        env: {
          DATABASE_URL: pgServer.connectionString,
          DIFFLAB_API_TOKEN: 'secret-cloud-token',
        },
      })
      const noOrgClient = createDifflabClient({
        mode: 'remote',
        apiUrl: server.apiUrl,
        token: 'secret-cloud-token',
      })

      // Act
      const err = await captureApiError(async () =>
        noOrgClient.unwrap(await noOrgClient.raw.GET('/api/workspaces')),
      )
      const rawHttp = await fetch(`${server.apiUrl}/api/workspaces`, {
        headers: { authorization: 'Bearer secret-cloud-token' },
      })

      // Assert
      expect(err.code).toBe('invalid_argument')
      expect(rawHttp.status).toBe(400)
    })

    it('should isolate records per x-difflab-org and accept legacy x-difflab-workspace header', async () => {
      // Arrange
      const ctx = await openContext('cloud-mode--isolate-records-per-org')
      const pgServer = await ctx.startPostgres()
      await ctx.runApiMigrate({ DATABASE_URL: pgServer.connectionString })
      const server = await ctx.startApiServer({
        mode: 'cloud',
        env: {
          DATABASE_URL: pgServer.connectionString,
          DIFFLAB_API_TOKEN: 'secret-cloud-token',
        },
      })
      const acmeClient = createDifflabClient({
        mode: 'remote',
        apiUrl: server.apiUrl,
        token: 'secret-cloud-token',
        organizationId: 'org-acme',
      })
      const globexClient = createDifflabClient({
        mode: 'remote',
        apiUrl: server.apiUrl,
        token: 'secret-cloud-token',
        organizationId: 'org-globex',
      })

      // Act
      acmeClient.unwrap(
        await acmeClient.raw.POST('/api/workspaces', {
          body: {
            key: 'SHARED',
            name: 'Acme Shared Key',
            repositoryUrls: ['https://github.com/acme/shared.git'],
          },
        }),
      )
      globexClient.unwrap(
        await globexClient.raw.POST('/api/workspaces', {
          body: {
            key: 'SHARED',
            name: 'Globex Shared Key',
            repositoryUrls: ['https://github.com/acme/shared.git'],
          },
        }),
      )
      const acmeList = acmeClient.unwrap(await acmeClient.raw.GET('/api/workspaces'))
      const globexList = globexClient.unwrap(await globexClient.raw.GET('/api/workspaces'))
      const legacyHeaderHttp = await fetch(`${server.apiUrl}/api/projects`, {
        headers: {
          authorization: 'Bearer secret-cloud-token',
          'x-difflab-workspace': 'org-acme',
          'x-difflab-api-version': '2026-11-01',
        },
      })
      const legacyHeaderJson = (await legacyHeaderHttp.json()) as {
        projects: Array<{ workspaceId: string; name: string }>
      }

      // Assert
      expect(acmeList.workspaces.map((w) => `${w.organizationId}:${w.name}`)).toEqual([
        'org-acme:Acme Shared Key',
      ])
      expect(globexList.workspaces.map((w) => `${w.organizationId}:${w.name}`)).toEqual([
        'org-globex:Globex Shared Key',
      ])
      expect(legacyHeaderHttp.status).toBe(200)
      expect(legacyHeaderJson.projects.map((p) => `${p.workspaceId}:${p.name}`)).toEqual([
        'org-acme:Acme Shared Key',
      ])
    })
  })

  describe('given the service is in local mode', () => {
    it('should allow loopback requests without Bearer or org headers and omit org UI chrome', async () => {
      // Arrange
      const ctx = await openContext('local-mode--allow-loopback-without-headers')
      const server = await ctx.startApiServer({ mode: 'local' })
      const client = createDifflabClient({ mode: 'local', apiUrl: server.apiUrl })

      // Act
      const response = client.unwrap(await client.raw.GET('/api/workspaces'))
      const pageHtml = await (await fetch(`${server.apiUrl}/`)).text()

      // Assert
      expect(response.workspaces).toEqual([])
      expect(pageHtml).not.toContain('Organization:')
    })

    it('should scope records to the implicit local organization', async () => {
      // Arrange
      const ctx = await openContext('local-mode--scope-records-to-local-org')
      const server = await ctx.startApiServer({ mode: 'local' })
      const client = createDifflabClient({ mode: 'local', apiUrl: server.apiUrl })

      // Act
      const created = client.unwrap(
        await client.raw.POST('/api/workspaces', {
          body: {
            key: 'LOCAL1',
            name: 'Local Workspace',
            repositoryUrls: [],
          },
        }),
      )

      // Assert
      expect(created.workspace.organizationId).toBe('local')
    })
  })

  describe('given cloud OIDC mode on a fresh database before personal-handle onboarding', () => {
    it('redirects /cli/login through /?returnTo=... until handle is claimed, then mints a valid CLI token', async () => {
      // Arrange
      const ctx = await openContext('cloud-oidc--cli-login-requires-handle-onboarding')
      const pgServer = await ctx.startPostgres()
      await ctx.runApiMigrate({ DATABASE_URL: pgServer.connectionString })
      const idp = await startMockOidcServer()
      extraCleanups.push(() => idp.stop())
      const port = await reserveFreePort()
      const origin = `http://127.0.0.1:${port}`
      const server = await ctx.startApiServer({
        mode: 'cloud',
        port,
        env: {
          DATABASE_URL: pgServer.connectionString,
          DIFFLAB_AUTH_PROVIDER: 'oidc',
          OIDC_ISSUER_URL: idp.issuerUrl,
          OIDC_CLIENT_ID: 'difflab-web',
          OIDC_CLIENT_SECRET: 'oidc-e2e-secret',
          SESSION_SECRET: 'e2e-session-secret-at-least-32-bytes',
          DIFFLAB_SITE_URL: origin,
          ORIGIN: origin,
        },
      })

      // Act 1: complete real PKCE sign-in to obtain a Better Auth session cookie for a brand-new user
      const sessionCookie = await signInWithMockOidc(server.apiUrl, idp, {
        email: 'carol@example.com',
        name: 'Carol',
        sub: 'oidc-carol-sub',
      })
      expect(sessionCookie).toContain('better-auth.session_data=')

      // Act 2: hit /cli/login BEFORE claiming a personal handle -> must redirect to onboarding, not mint default org
      const loopbackCallback = 'http://127.0.0.1:45678/callback'
      const cliState = 'e2e-cli-state-1'
      const cliLoginPath = `/cli/login?callback=${encodeURIComponent(loopbackCallback)}&state=${cliState}`
      const beforeClaimRes = await fetch(`${server.apiUrl}${cliLoginPath}`, {
        redirect: 'manual',
        headers: { cookie: sessionCookie },
      })

      // Assert 2: redirected to /?returnTo=/cli/login?... with no token minted
      expect(beforeClaimRes.status).toBe(302)
      const beforeLocation = beforeClaimRes.headers.get('location') ?? ''
      const onboardingRedirect = new URL(beforeLocation, server.apiUrl)
      expect(onboardingRedirect.pathname).toBe('/')
      expect(onboardingRedirect.searchParams.get('returnTo')).toBe(cliLoginPath)
      expect(beforeLocation).not.toContain('token=')

      // Act 3: claim personal handle via real API route
      const claimRes = await fetch(`${server.apiUrl}/api/users/me/personal-account`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: sessionCookie,
        },
        body: JSON.stringify({ handle: 'carol' }),
      })
      expect(claimRes.status).toBe(201)
      const claimBody = (await claimRes.json()) as { organization: { id: string; slug: string } }
      expect(claimBody.organization.slug).toBe('carol')

      // Act 4: return to /cli/login -> now mints CLI token bound to Carol's real personal org
      const afterClaimRes = await fetch(`${server.apiUrl}${cliLoginPath}`, {
        redirect: 'manual',
        headers: { cookie: sessionCookie },
      })
      expect(afterClaimRes.status).toBe(302)
      const loopbackTarget = new URL(afterClaimRes.headers.get('location') ?? '')
      expect(`${loopbackTarget.origin}${loopbackTarget.pathname}`).toBe(loopbackCallback)
      expect(loopbackTarget.searchParams.get('state')).toBe(cliState)
      expect(loopbackTarget.searchParams.get('organizationId')).toBe(claimBody.organization.id)
      expect(loopbackTarget.searchParams.get('handle')).toBe('carol')
      const cliToken = loopbackTarget.searchParams.get('token')
      expect(cliToken).toBeTruthy()

      // Assert 4: minted CLI token accesses /api/workspaces without 403 Forbidden organization access
      const wsRes = await fetch(`${server.apiUrl}/api/workspaces`, {
        headers: {
          authorization: `Bearer ${cliToken}`,
          'x-difflab-org': claimBody.organization.id,
        },
      })
      expect(wsRes.status).toBe(200)
    }, 30_000)
  })

  describe('given cloud OIDC mode with PostgreSQL and a signed-in user', () => {
    const uuidSubA = '11111111-2222-4333-8444-555555555555'
    const uuidSubB = '66666666-7777-4888-8999-aaaaaaaaaaaa'
    const unverifiedSubB = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff'
    const sessionSecret = 'e2e-oidc-identity-decoupling-secret-32b'

    let suiteCtx: E2ETestContext
    let pgConnectionString: string
    let idpA: MockOidcServer
    let idpB: MockOidcServer
    let orgId: string
    let internalUserId: string

    async function startOidcServer(idp: MockOidcServer) {
      const port = await reserveFreePort()
      const origin = `http://127.0.0.1:${port}`
      return await suiteCtx.startApiServer({
        mode: 'cloud',
        port,
        env: {
          DATABASE_URL: pgConnectionString,
          DIFFLAB_AUTH_PROVIDER: 'oidc',
          OIDC_ISSUER_URL: idp.issuerUrl,
          OIDC_CLIENT_ID: 'difflab-web',
          OIDC_CLIENT_SECRET: 'oidc-e2e-secret',
          SESSION_SECRET: sessionSecret,
          DIFFLAB_SITE_URL: origin,
          ORIGIN: origin,
        },
      })
    }

    beforeAll(async () => {
      suiteCtx = await createE2EContext('web', 'auth', 'cloud-oidc--identity-decoupling')
      const pgServer = await suiteCtx.startPostgres()
      pgConnectionString = pgServer.connectionString
      await suiteCtx.runApiMigrate({ DATABASE_URL: pgConnectionString })
      idpA = await startMockOidcServer()
      idpB = await startMockOidcServer()

      const serverA = await startOidcServer(idpA)
      try {
        const cookieA = await signInWithMockOidc(serverA.apiUrl, idpA, {
          email: 'ada@old.example.com',
          emailVerified: true,
          name: 'Ada Lovelace',
          sub: uuidSubA,
        })
        const claimRes = await fetch(`${serverA.apiUrl}/api/users/me/personal-account`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: cookieA },
          body: JSON.stringify({ handle: 'ada' }),
        })
        expect(claimRes.status).toBe(201)
        const claimBody = (await claimRes.json()) as {
          organization: { id: string; ownerUserId: string }
        }
        orgId = claimBody.organization.id
        internalUserId = claimBody.organization.ownerUserId

        const createWsRes = await fetch(`${serverA.apiUrl}/api/workspaces`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            cookie: cookieA,
            'x-difflab-org': orgId,
          },
          body: JSON.stringify({ key: 'CORE', name: 'Core Platform', repositoryUrls: [] }),
        })
        expect(createWsRes.status).toBe(201)
      } finally {
        await serverA.stop()
      }
    }, 30_000)

    afterAll(async () => {
      await idpA?.stop()
      await idpB?.stop()
      await suiteCtx?.cleanup()
    })

    it('when signing in with a UUID-formatted IdP subject, then Difflab assigns a distinct internal user ID', () => {
      expect(internalUserId).toBeTruthy()
      expect(internalUserId).not.toBe(uuidSubA)
    })

    it('when the user changes email at the same IdP, then the user retains access to their existing workspace', async () => {
      // Arrange
      const serverA = await startOidcServer(idpA)
      try {
        // Act
        const renamedCookie = await signInWithMockOidc(serverA.apiUrl, idpA, {
          email: 'ada@new.example.com',
          emailVerified: true,
          name: 'Ada Lovelace',
          sub: uuidSubA,
        })
        const wsRes = await fetch(`${serverA.apiUrl}/api/workspaces`, {
          headers: { cookie: renamedCookie, 'x-difflab-org': orgId },
        })
        const wsBody = (await wsRes.json()) as { workspaces: Array<{ key: string }> }

        // Assert
        expect(wsRes.status).toBe(200)
        expect(wsBody.workspaces.map((w) => w.key)).toEqual(['CORE'])
      } finally {
        await serverA.stop()
      }
    }, 30_000)

    it('when Difflab switches to a new OIDC issuer with a verified email, then the user re-links and keeps their workspace', async () => {
      // Arrange
      const serverB = await startOidcServer(idpB)
      try {
        // Act
        const cutoverCookie = await signInWithMockOidc(serverB.apiUrl, idpB, {
          email: 'ADA@OLD.EXAMPLE.COM',
          emailVerified: true,
          name: 'Ada Lovelace',
          sub: uuidSubB,
        })
        const wsRes = await fetch(`${serverB.apiUrl}/api/workspaces`, {
          headers: { cookie: cutoverCookie, 'x-difflab-org': orgId },
        })
        const wsBody = (await wsRes.json()) as { workspaces: Array<{ key: string }> }

        // Assert
        expect(wsRes.status).toBe(200)
        expect(wsBody.workspaces.map((w) => w.key)).toEqual(['CORE'])
      } finally {
        await serverB.stop()
      }
    }, 30_000)

    it('when an unlinked login presents an existing email unverified, then the server rejects with 403 without adding a link', async () => {
      // Arrange
      const serverB = await startOidcServer(idpB)
      try {
        // Act
        const unverifiedCookie = await signInWithMockOidc(serverB.apiUrl, idpB, {
          email: 'ada@old.example.com',
          emailVerified: false,
          name: 'Spoofer',
          sub: unverifiedSubB,
        })
        const wsRes = await fetch(`${serverB.apiUrl}/api/workspaces`, {
          headers: { cookie: unverifiedCookie, 'x-difflab-org': orgId },
        })

        // Assert
        expect(wsRes.status).toBe(403)
        const pool = new pg.Pool({ connectionString: pgConnectionString })
        try {
          const rows = await pool.query<{ oidc_sub: string }>(
            'SELECT oidc_sub FROM user_oidc_identities ORDER BY linked_at ASC',
          )
          expect(rows.rows.map((r) => r.oidc_sub)).toEqual([uuidSubA, uuidSubB])
        } finally {
          await pool.end()
        }
      } finally {
        await serverB.stop()
      }
    }, 30_000)
  })
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  while (extraCleanups.length > 0) {
    const fn = extraCleanups.pop()
    await fn?.()
  }
  if (activeCtx) {
    const current = activeCtx
    activeCtx = null
    await current.cleanup()
  }
})

// Helpers ---------------------------------------------------------------------
async function captureApiError(operation: () => Promise<unknown>): Promise<DifflabApiError> {
  try {
    await operation()
    throw new Error('Expected DifflabApiError, but request succeeded')
  } catch (error) {
    expect(error).toBeInstanceOf(DifflabApiError)
    return error as DifflabApiError
  }
}
