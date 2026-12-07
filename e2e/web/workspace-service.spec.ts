import { afterEach, describe, expect, it } from 'bun:test'
import { createDifflabClient, DifflabApiError } from 'difflab-client-ts'
import { createE2EContext, type E2ETestContext } from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
let activeCtx: E2ETestContext | null = null

async function openService(label: string) {
  const ctx = await createE2EContext('web', 'workspace-service', label)
  activeCtx = ctx
  const server = await ctx.startApiServer({ mode: 'local' })
  const client = createDifflabClient({ mode: 'local', apiUrl: server.apiUrl })
  return { ctx, server, client }
}

// Tests -----------------------------------------------------------------------
describe('given a running difflab-web workspace API', () => {
  describe('when creating a new workspace with POST /api/workspaces', () => {
    it('should return 400 invalid_argument given an invalid workspace key or repository URL', async () => {
      // Arrange
      const { ctx, server, client } = await openService(
        'create-workspace--400-given-invalid-key-or-url',
      )

      // Act
      const invalidKeyErr = await captureApiError(async () =>
        client.unwrap(
          await client.raw.POST('/api/workspaces', {
            body: { key: '9BAD!', name: 'Invalid Key', repositoryUrls: [] },
          }),
        ),
      )
      const invalidUrlErr = await captureApiError(async () =>
        client.unwrap(
          await client.raw.POST('/api/workspaces', {
            body: {
              key: 'VALID',
              name: 'Invalid URL',
              repositoryUrls: ['not-a-valid-git-url'],
            },
          }),
        ),
      )
      const invalidKeyHttp = await fetch(`${server.apiUrl}/api/workspaces`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key: '1', name: 'Too Short' }),
      })

      // Assert
      expect(invalidKeyErr.code).toBe('invalid_argument')
      expect(invalidUrlErr.code).toBe('invalid_argument')
      expect(invalidKeyHttp.status).toBe(400)
      expect(await ctx.readApiLog()).toContain('difflab-web.request')
    })

    it('should persist the workspace and canonical repository links given a valid new workspace', async () => {
      // Arrange
      const { client } = await openService('create-workspace--persist-valid-workspace-and-links')

      // Act
      const response = client.unwrap(
        await client.raw.POST('/api/workspaces', {
          body: {
            key: 'difflab',
            name: 'Difflab Core',
            repositoryUrls: ['git@github.com:difflab-io/difflab.git'],
          },
        }),
      )

      // Assert
      expect(response.workspace.key).toBe('DIFFLAB')
      expect(response.workspace.name).toBe('Difflab Core')
      expect(response.workspace.gitRemotes.map((repo) => repo.remoteUrl)).toEqual([
        'https://github.com/difflab-io/difflab',
      ])
      expect(response.workspace.gitRemotes.map((repo) => repo.slug)).toEqual([
        'github.com--difflab-io--difflab',
      ])
    })

    it('should return 409 already_exists given a duplicate workspace key in the same organization', async () => {
      // Arrange
      const { server, client } = await openService(
        'create-workspace--409-given-duplicate-workspace-key',
      )
      client.unwrap(
        await client.raw.POST('/api/workspaces', {
          body: { key: 'DUPE', name: 'Original Workspace', repositoryUrls: [] },
        }),
      )

      // Act
      const err = await captureApiError(async () =>
        client.unwrap(
          await client.raw.POST('/api/workspaces', {
            body: { key: 'dupe', name: 'Conflicting Workspace', repositoryUrls: [] },
          }),
        ),
      )
      const duplicateHttp = await fetch(`${server.apiUrl}/api/workspaces`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key: 'DUPE', name: 'Conflicting Workspace' }),
      })

      // Assert
      expect(err.code).toBe('already_exists')
      expect(duplicateHttp.status).toBe(409)
    })
  })

  describe('when listing or fetching workspaces with GET /api/workspaces and GET /api/workspaces/{key}', () => {
    it('should return workspaces with their linked repositories and keep deprecated /api/projects working with deprecation headers', async () => {
      // Arrange
      const { server, client } = await openService(
        'get-and-list--return-workspaces-and-legacy-projects-alias',
      )
      client.unwrap(
        await client.raw.POST('/api/workspaces', {
          body: {
            key: 'BETA',
            name: 'Beta Service',
            repositoryUrls: ['https://github.com/acme/beta.git'],
          },
        }),
      )
      client.unwrap(
        await client.raw.POST('/api/workspaces', {
          body: {
            key: 'ALPHA',
            name: 'Alpha Service',
            repositoryUrls: ['https://github.com/acme/alpha.git'],
          },
        }),
      )

      // Act
      const listed = client.unwrap(await client.raw.GET('/api/workspaces'))
      const fetched = client.unwrap(
        await client.raw.GET('/api/workspaces/{key}', { params: { path: { key: 'alpha' } } }),
      )
      const legacyHttp = await fetch(`${server.apiUrl}/api/projects`, {
        headers: { 'x-difflab-api-version': '2026-11-01' },
      })
      const legacyJson = (await legacyHttp.json()) as { projects: Array<{ key: string }> }

      // Assert
      expect(listed.workspaces.map((w) => w.key)).toEqual(['ALPHA', 'BETA'])
      expect(fetched.workspace.key).toBe('ALPHA')
      expect(fetched.workspace.gitRemotes.map((r) => r.remoteUrl)).toEqual([
        'https://github.com/acme/alpha',
      ])
      expect(legacyHttp.status).toBe(200)
      expect(legacyHttp.headers.get('deprecation')).toBe('true')
      expect(legacyJson.projects.map((p) => p.key)).toEqual(['ALPHA', 'BETA'])
    })

    it('should return 404 not_found given an unknown workspace key', async () => {
      // Arrange
      const { server, client } = await openService('get-workspace--404-given-unknown-key')

      // Act
      const err = await captureApiError(async () =>
        client.unwrap(
          await client.raw.GET('/api/workspaces/{key}', { params: { path: { key: 'MISSING' } } }),
        ),
      )
      const rawHttp = await fetch(`${server.apiUrl}/api/workspaces/MISSING`)

      // Assert
      expect(err.code).toBe('not_found')
      expect(rawHttp.status).toBe(404)
    })
  })

  describe('when linking a Git remote to a workspace with POST /api/workspaces/{key}/repositories', () => {
    it('should attach the normalized repository link idempotently', async () => {
      // Arrange
      const { client } = await openService('link-repository--attach-normalized-link')
      client.unwrap(
        await client.raw.POST('/api/workspaces', {
          body: { key: 'PLATFORM', name: 'Platform', repositoryUrls: [] },
        }),
      )

      // Act
      const firstLink = client.unwrap(
        await client.raw.POST('/api/workspaces/{key}/repositories', {
          params: { path: { key: 'platform' } },
          body: { remoteUrl: 'git@github.com:acme/platform-web.git' },
        }),
      )
      const idempotentLink = client.unwrap(
        await client.raw.POST('/api/workspaces/{key}/repositories', {
          params: { path: { key: 'PLATFORM' } },
          body: { remoteUrl: 'https://github.com/acme/platform-web' },
        }),
      )

      // Assert
      expect(firstLink.repository.remoteUrl).toBe('https://github.com/acme/platform-web')
      expect(idempotentLink.repository.id).toBe(firstLink.repository.id)
    })

    it('should return 409 already_exists given a URL already linked to another workspace in the same organization', async () => {
      // Arrange
      const { server, client } = await openService(
        'link-repository--409-given-url-linked-to-another-workspace',
      )
      client.unwrap(
        await client.raw.POST('/api/workspaces', {
          body: {
            key: 'ONE',
            name: 'Workspace One',
            repositoryUrls: ['https://github.com/acme/shared-repo.git'],
          },
        }),
      )
      client.unwrap(
        await client.raw.POST('/api/workspaces', {
          body: { key: 'TWO', name: 'Workspace Two', repositoryUrls: [] },
        }),
      )

      // Act
      const err = await captureApiError(async () =>
        client.unwrap(
          await client.raw.POST('/api/workspaces/{key}/repositories', {
            params: { path: { key: 'TWO' } },
            body: { remoteUrl: 'git@github.com:acme/shared-repo.git' },
          }),
        ),
      )
      const conflictHttp = await fetch(`${server.apiUrl}/api/workspaces/TWO/repositories`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ remoteUrl: 'https://github.com/acme/shared-repo' }),
      })

      // Assert
      expect(err.code).toBe('already_exists')
      expect(conflictHttp.status).toBe(409)
    })
  })
})

describe('given a cloud PostgreSQL difflab-web instance', () => {
  it('when creating an organization and custom team via /api/organizations, then default and custom teams persist', async () => {
    // Arrange
    const ctx = await createE2EContext('web', 'workspace-service', 'cloud-org-and-teams')
    activeCtx = ctx
    const pgServer = await ctx.startPostgres()
    await ctx.runApiMigrate({ DATABASE_URL: pgServer.connectionString })
    const server = await ctx.startApiServer({
      mode: 'cloud',
      env: {
        DATABASE_URL: pgServer.connectionString,
        DIFFLAB_API_TOKEN: 'secret-cloud-token',
      },
    })
    const client = createDifflabClient({
      mode: 'remote',
      apiUrl: server.apiUrl,
      token: 'secret-cloud-token',
      organizationId: 'acme',
    })

    // Act
    const created = client.unwrap(
      await client.raw.POST('/api/organizations', {
        body: { slug: 'acme', name: 'Acme Corp' },
      }),
    )
    const team = client.unwrap(
      await client.raw.POST('/api/organizations/{slug}/teams', {
        params: { path: { slug: 'acme' } },
        body: { slug: 'platform', name: 'Platform' },
      }),
    )
    const listedTeams = client.unwrap(
      await client.raw.GET('/api/organizations/{slug}/teams', {
        params: { path: { slug: 'acme' } },
      }),
    )
    const otherOrgClient = createDifflabClient({
      mode: 'remote',
      apiUrl: server.apiUrl,
      token: 'secret-cloud-token',
      organizationId: 'other-org',
    })
    const crossTenantErr = await captureApiError(async () =>
      otherOrgClient.unwrap(
        await otherOrgClient.raw.GET('/api/organizations/{slug}/teams', {
          params: { path: { slug: 'acme' } },
        }),
      ),
    )

    // Assert
    expect(created.organization.slug).toBe('acme')
    expect(created.defaultTeam.isDefault).toBe(true)
    expect(team.team.slug).toBe('platform')
    expect(listedTeams.teams.map((t) => t.slug)).toEqual(['default', 'platform'])
    expect(crossTenantErr.status).toBe(404)
    expect(crossTenantErr.code).toBe('not_found')
  })

  it('should persist and clear workspace icon and color via PATCH /api/workspaces/{key}', async () => {
    // Arrange
    const { client } = await openService('update-workspace--icon-and-color')
    client.unwrap(
      await client.raw.POST('/api/workspaces', {
        body: { key: 'STYLE', name: 'Styled Workspace', repositoryUrls: [] },
      }),
    )

    // Act
    const updated = client.unwrap(
      await client.raw.PATCH('/api/workspaces/{key}', {
        params: { path: { key: 'STYLE' } },
        body: { name: 'Styled WS', icon: 'rocket', color: 'violet' },
      }),
    )
    const cleared = client.unwrap(
      await client.raw.PATCH('/api/workspaces/{key}', {
        params: { path: { key: 'STYLE' } },
        body: { icon: null, color: null },
      }),
    )

    // Assert
    expect(updated.workspace.name).toBe('Styled WS')
    expect(updated.workspace.icon).toBe('rocket')
    expect(updated.workspace.color).toBe('violet')
    expect(cleared.workspace.icon).toBeNull()
    expect(cleared.workspace.color).toBeNull()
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
