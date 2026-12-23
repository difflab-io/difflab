import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { createDifflabClient } from 'difflab-client-ts'
import { startMockOidcServer, type MockOidcServer } from '../common/mock-oidc.js'
import {
  authenticateViaCliLoopback,
  buildCookieHeaderFromStorageState,
  cleanupRemoteRunners,
  ensureRemoteWorkspace,
  type AuthenticatedCliSession,
  type StoredCliCredentials,
} from '../common/oidc-e2e-auth.js'
import {
  createE2EContext,
  type E2ETestContext,
  type RunningApiServer,
  type RunningPostgres,
} from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
const USER_EMAIL = 'ci-user@example.com'
const USER_NAME = 'CI Tester'
const USER_HANDLE = 'ci-tester'
const ALLOWLIST = new Set([USER_HANDLE])

// Tests -----------------------------------------------------------------------
describe('given a cloud Difflab deployment backed by an OIDC identity provider', () => {
  let ctx: E2ETestContext
  let pgServer: RunningPostgres
  let idp: MockOidcServer
  let server: RunningApiServer
  let storeDir = ''
  let fakeHome = ''
  let firstSession: AuthenticatedCliSession

  beforeAll(async () => {
    ctx = await createE2EContext('web', 'oidc-e2e-auth', 'browser-cli-login-flow')
    fakeHome = join(ctx.rootDir, 'fake-home')
    storeDir = join(ctx.rootDir, 'isolated-oidc-store')
    await mkdir(join(fakeHome, '.difflab'), { recursive: true })

    pgServer = await ctx.startPostgres()
    await ctx.runApiMigrate({ DATABASE_URL: pgServer.connectionString })
    idp = await startMockOidcServer('difflab-web', {
      email: USER_EMAIL,
      name: USER_NAME,
      sub: `sub-${USER_EMAIL}`,
    })
    server = await ctx.startApiServer({
      mode: 'cloud',
      env: {
        DATABASE_URL: pgServer.connectionString,
        DIFFLAB_AUTH_PROVIDER: 'oidc',
        OIDC_ISSUER_URL: idp.issuerUrl,
        OIDC_CLIENT_ID: 'difflab-web',
        OIDC_CLIENT_SECRET: 'difflab-web-secret',
        SESSION_SECRET: 'oidc-e2e-auth-session-secret-32chars',
        DIFFLAB_API_TOKEN: 'oidc-e2e-api-token',
      },
    })

    // First-time browser CLI sign-in redirects through OIDC and claims the user's personal handle.
    firstSession = await authenticateViaCliLoopback({
      baseUrl: server.serverUrl,
      storeDir,
      handle: USER_HANDLE,
      expectedEmail: USER_EMAIL,
      displayName: USER_NAME,
      homeDir: fakeHome,
      completeIdpLogin: async () => undefined,
      log: () => undefined,
    })

    await writeFile(
      join(ctx.rootDir, 'cli-login-session.json'),
      `${JSON.stringify(
        {
          handle: firstSession.handle,
          email: firstSession.email,
          apiUrl: firstSession.apiUrl,
          reused: firstSession.reused,
          hasToken: firstSession.credentials.token.length > 0,
        },
        null,
        2,
      )}\n`,
      'utf8',
    )
  }, 60_000)

  afterAll(async () => {
    await server?.stop()
    await idp?.stop()
    await pgServer?.stop()
    await ctx?.cleanup()
  })

  describe('when a first-time user signs in to the CLI through the browser and claims a personal handle', () => {
    it('then Difflab saves private CLI credentials and a valid browser session for the claimed account', async () => {
      // Arrange
      const client = createDifflabClient({
        mode: 'remote',
        apiUrl: server.serverUrl,
        token: firstSession.credentials.token,
        organizationId: firstSession.handle,
      })

      // Act
      const health = client.unwrap(await client.raw.GET('/api/health'))
      const credsStat = await lstat(firstSession.credentialsPath)
      const stateStat = await lstat(firstSession.storageStatePath)
      const stored = JSON.parse(
        await readFile(firstSession.credentialsPath, 'utf8'),
      ) as StoredCliCredentials
      const cookieHeader = await buildCookieHeaderFromStorageState(
        firstSession.storageStatePath,
        server.serverUrl,
      )

      // Assert
      expect(firstSession.reused).toBe(false)
      expect(firstSession.handle).toBe(USER_HANDLE)
      expect(firstSession.email).toBe(USER_EMAIL)
      expect(health.auth.authenticated).toBe(true)
      expect(health.auth.user?.email).toBe(USER_EMAIL)
      expect(credsStat.mode & 0o777).toBe(0o600)
      expect(stateStat.mode & 0o777).toBe(0o600)
      expect(stored.handle).toBe(USER_HANDLE)
      expect(stored.email).toBe(USER_EMAIL)
      expect(cookieHeader).toContain('better-auth.')
    })
  })

  describe('when the user already holds a valid CLI session', () => {
    it('then re-authenticating reuses the existing session without contacting the identity provider', async () => {
      // Arrange
      let idpPrompted = false

      // Act
      const reused = await authenticateViaCliLoopback({
        baseUrl: server.serverUrl,
        storeDir,
        handle: USER_HANDLE,
        expectedEmail: USER_EMAIL,
        homeDir: fakeHome,
        completeIdpLogin: async () => {
          idpPrompted = true
        },
        log: () => undefined,
      })

      // Assert
      expect(reused.reused).toBe(true)
      expect(idpPrompted).toBe(false)
      expect(reused.credentials.token).toBe(firstSession.credentials.token)
    })
  })

  describe('when the authenticated user sets up a workspace and cleans up temporary runners', () => {
    it('then the workspace is accessible via the typed API client and runner cleanup completes cleanly', async () => {
      // Arrange
      const client = createDifflabClient({
        mode: 'remote',
        apiUrl: server.serverUrl,
        token: firstSession.credentials.token,
        organizationId: USER_HANDLE,
      })

      // Act
      await ensureRemoteWorkspace({
        apiUrl: server.serverUrl,
        token: firstSession.credentials.token,
        handle: USER_HANDLE,
        workspaceKey: 'E2E',
        allowedHandles: ALLOWLIST,
      })
      const workspace = client.unwrap(
        await client.raw.GET('/api/workspaces/{key}', { params: { path: { key: 'E2E' } } }),
      )
      const cleanup = await cleanupRemoteRunners({
        apiUrl: server.serverUrl,
        token: firstSession.credentials.token,
        handle: USER_HANDLE,
        allowedHandles: ALLOWLIST,
      })

      // Assert
      expect(workspace.workspace.key).toBe('E2E')
      expect(cleanup.handle).toBe(USER_HANDLE)
      expect(cleanup.deletedRunnerIds).toEqual([])
    })
  })
})
