import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { startMockOidcServer, type MockOidcServer } from '../common/mock-oidc.js'
import {
  assertIsolatedStorePath,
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
const TEST_EMAIL = 'ci-user@example.com'
const TEST_NAME = 'CI Tester'
const TEST_HANDLE = 'ci-tester'
const ALLOWLIST = new Set([TEST_HANDLE])

// Tests -----------------------------------------------------------------------
describe('given a cloud difflab-web server backed by a generic OIDC provider', () => {
  let ctx: E2ETestContext
  let pgServer: RunningPostgres
  let idp: MockOidcServer
  let server: RunningApiServer
  let storeDir = ''
  let fakeHome = ''
  let firstSession: AuthenticatedCliSession

  beforeAll(async () => {
    ctx = await createE2EContext('web', 'oidc-e2e-auth', 'loopback-flow')
    fakeHome = join(ctx.rootDir, 'fake-home')
    storeDir = join(ctx.rootDir, 'isolated-oidc-store')
    await mkdir(join(fakeHome, '.difflab'), { recursive: true })

    pgServer = await ctx.startPostgres()
    await ctx.runApiMigrate({ DATABASE_URL: pgServer.connectionString })
    idp = await startMockOidcServer('difflab-web')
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

    // First login triggers onboarding handle claim and persists mode-0600 credentials + storageState.
    firstSession = await authenticateViaCliLoopback({
      baseUrl: server.serverUrl,
      storeDir,
      handle: TEST_HANDLE,
      expectedEmail: TEST_EMAIL,
      displayName: TEST_NAME,
      homeDir: fakeHome,
      completeIdpLogin: async (page) => {
        await page.locator('input[name="email"]').waitFor({ state: 'visible', timeout: 30_000 })
        await page.locator('input[name="email"]').fill(TEST_EMAIL)
        await page.locator('input[name="name"]').fill(TEST_NAME)
        await page.getByRole('button', { name: /sign in/i }).click()
      },
      log: () => undefined,
    })
  }, 60_000)

  afterAll(async () => {
    await server?.stop()
    idp?.stop()
    await pgServer?.stop()
    await ctx?.cleanup()
  })

  it('when authenticating a first-time user via /cli/login, then it completes onboarding and writes mode-0600 credentials and storageState', async () => {
    // Assert
    expect(firstSession.reused).toBe(false)
    expect(firstSession.handle).toBe(TEST_HANDLE)
    expect(firstSession.email).toBe(TEST_EMAIL)
    expect(firstSession.credentials.token.length).toBeGreaterThan(20)

    const credsStat = await lstat(firstSession.credentialsPath)
    const stateStat = await lstat(firstSession.storageStatePath)
    expect(credsStat.mode & 0o777).toBe(0o600)
    expect(stateStat.mode & 0o777).toBe(0o600)

    const stored = JSON.parse(
      await readFile(firstSession.credentialsPath, 'utf8'),
    ) as StoredCliCredentials
    expect(stored.handle).toBe(TEST_HANDLE)
    expect(stored.email).toBe(TEST_EMAIL)

    const cookieHeader = await buildCookieHeaderFromStorageState(
      firstSession.storageStatePath,
      server.serverUrl,
    )
    expect(cookieHeader).toContain('better-auth.')
  })

  it('when authenticating again without --force, then it reuses the verified isolated session without calling the IdP callback', async () => {
    // Arrange
    let idpCalled = false

    // Act
    const reused = await authenticateViaCliLoopback({
      baseUrl: server.serverUrl,
      storeDir,
      handle: TEST_HANDLE,
      expectedEmail: TEST_EMAIL,
      homeDir: fakeHome,
      completeIdpLogin: async () => {
        idpCalled = true
      },
      log: () => undefined,
    })

    // Assert
    expect(reused.reused).toBe(true)
    expect(idpCalled).toBe(false)
    expect(reused.credentials.token).toBe(firstSession.credentials.token)
  })

  it('when ensuring an E2E workspace and cleaning up runners under the allowlisted handle, then workspace creation and runner teardown succeed', async () => {
    // Act
    await ensureRemoteWorkspace({
      apiUrl: server.serverUrl,
      token: firstSession.credentials.token,
      handle: TEST_HANDLE,
      workspaceKey: 'E2E',
      allowedHandles: ALLOWLIST,
    })

    const wsRes = await fetch(`${server.serverUrl}/api/workspaces/E2E`, {
      headers: {
        authorization: `Bearer ${firstSession.credentials.token}`,
        'x-difflab-org': TEST_HANDLE,
      },
    })
    const cleanup = await cleanupRemoteRunners({
      apiUrl: server.serverUrl,
      token: firstSession.credentials.token,
      handle: TEST_HANDLE,
      allowedHandles: ALLOWLIST,
    })

    // Assert
    expect(wsRes.status).toBe(200)
    expect(cleanup.handle).toBe(TEST_HANDLE)
    expect(cleanup.deletedRunnerIds).toEqual([])
  })
})

describe('given store-isolation, cookie-filtering, and handle-allowlist guards', () => {
  let tempDir = ''

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'difflab-oidc-auth-guards-'))
    await mkdir(join(tempDir, 'home', '.difflab'), { recursive: true })
  })

  afterAll(async () => {
    if (tempDir) await rm(tempDir, { recursive: true, force: true })
  })

  it('when assertIsolatedStorePath receives $HOME/.difflab or a nested path, then it throws', () => {
    const homeDir = join(tempDir, 'home')
    expect(() => assertIsolatedStorePath(join(homeDir, '.difflab'), homeDir)).toThrow(
      /Refusing to write E2E credentials/,
    )
    expect(() => assertIsolatedStorePath(join(homeDir, '.difflab', 'nested'), homeDir)).toThrow(
      /Refusing to write E2E credentials/,
    )
    expect(() => assertIsolatedStorePath(join(tempDir, 'isolated'), homeDir)).not.toThrow()
  })

  it('when storageState contains expired and foreign-host cookies, then buildCookieHeaderFromStorageState returns only matching unexpired cookies', async () => {
    // Arrange
    const statePath = join(tempDir, 'storageState.json')
    const future = Math.floor(Date.now() / 1000) + 3600
    const past = Math.floor(Date.now() / 1000) - 3600
    await writeFile(
      statePath,
      JSON.stringify({
        cookies: [
          {
            name: 'better-auth.session_token',
            value: 'ok',
            domain: 'difflab.example.com',
            path: '/',
            expires: future,
          },
          {
            name: 'expired',
            value: 'no',
            domain: 'difflab.example.com',
            path: '/',
            expires: past,
          },
          {
            name: 'idp_session',
            value: 'foreign',
            domain: 'idp.example.org',
            path: '/',
            expires: future,
          },
        ],
      }),
      'utf8',
    )

    // Act
    const header = await buildCookieHeaderFromStorageState(
      statePath,
      'https://difflab.example.com/ci-tester/sandboxes',
    )

    // Assert
    expect(header).toBe('better-auth.session_token=ok')
  })

  it('when cleanupRemoteRunners receives a handle outside allowedHandles, then it rejects before calling fetch', async () => {
    // Arrange
    let called = false
    const mockFetch = async () => {
      called = true
      return Response.json({})
    }

    // Act & Assert
    await expect(
      cleanupRemoteRunners({
        apiUrl: 'https://difflab.example.com',
        token: 'tok',
        handle: 'personal-user',
        allowedHandles: ALLOWLIST,
        fetchImpl: mockFetch,
      }),
    ).rejects.toThrow(/Refusing to mutate non-allowlisted handle/)
    expect(called).toBe(false)
  })
})
