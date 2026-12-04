import { afterEach, describe, expect, it } from 'bun:test'
import { createDifflabClient, DifflabApiError } from 'difflab-client-ts'
import {
  createE2EContext,
  isTcpPortListening,
  reserveFreePort,
  type E2ETestContext,
} from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
let activeCtx: E2ETestContext | null = null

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
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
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
