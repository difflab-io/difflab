import { afterEach, describe, expect, it } from 'bun:test'
import { createDifflabClient, DifflabApiError } from 'difflab-client-ts'
import { createE2EContext, type E2ETestContext } from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
let activeCtx: E2ETestContext | null = null

async function openService(label: string) {
  const ctx = await createE2EContext('web', 'project-service', label)
  activeCtx = ctx
  const server = await ctx.startApiServer({ mode: 'local' })
  const client = createDifflabClient({ mode: 'local', apiUrl: server.apiUrl })
  return { ctx, server, client }
}

// Tests -----------------------------------------------------------------------
describe('given a running difflab-web project API', () => {
  describe('when creating a new project with POST /api/projects', () => {
    it('should return 400 invalid_argument given an invalid project key or repository URL', async () => {
      // Arrange
      const { ctx, server, client } = await openService(
        'create-project--400-given-invalid-key-or-url',
      )

      // Act
      const invalidKeyErr = await captureApiError(async () =>
        client.unwrap(
          await client.raw.POST('/api/projects', {
            body: { key: '9BAD!', name: 'Invalid Key', repositoryUrls: [] },
          }),
        ),
      )
      const invalidUrlErr = await captureApiError(async () =>
        client.unwrap(
          await client.raw.POST('/api/projects', {
            body: {
              key: 'VALID',
              name: 'Invalid URL',
              repositoryUrls: ['not-a-valid-git-url'],
            },
          }),
        ),
      )
      const invalidKeyHttp = await fetch(`${server.apiUrl}/api/projects`, {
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

    it('should persist the project and canonical repository links given a valid new project', async () => {
      // Arrange
      const { client } = await openService('create-project--persist-valid-project-and-links')

      // Act
      const response = client.unwrap(
        await client.raw.POST('/api/projects', {
          body: {
            key: 'difflab',
            name: 'Difflab Core',
            repositoryUrls: ['git@github.com:difflab-io/difflab.git'],
          },
        }),
      )

      // Assert
      expect(response.project.key).toBe('DIFFLAB')
      expect(response.project.name).toBe('Difflab Core')
      expect(response.project.gitRemotes.map((repo) => repo.remoteUrl)).toEqual([
        'https://github.com/difflab-io/difflab',
      ])
      expect(response.project.gitRemotes.map((repo) => repo.slug)).toEqual([
        'github.com--difflab-io--difflab',
      ])
    })

    it('should return 409 already_exists given a duplicate project key in the same workspace', async () => {
      // Arrange
      const { server, client } = await openService(
        'create-project--409-given-duplicate-project-key',
      )
      client.unwrap(
        await client.raw.POST('/api/projects', {
          body: { key: 'DUPE', name: 'Original Project', repositoryUrls: [] },
        }),
      )

      // Act
      const err = await captureApiError(async () =>
        client.unwrap(
          await client.raw.POST('/api/projects', {
            body: { key: 'dupe', name: 'Conflicting Project', repositoryUrls: [] },
          }),
        ),
      )
      const duplicateHttp = await fetch(`${server.apiUrl}/api/projects`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key: 'DUPE', name: 'Conflicting Project' }),
      })

      // Assert
      expect(err.code).toBe('already_exists')
      expect(duplicateHttp.status).toBe(409)
    })
  })

  describe('when listing or fetching projects with GET /api/projects and GET /api/projects/{key}', () => {
    it('should return projects with their linked repositories given existing projects', async () => {
      // Arrange
      const { client } = await openService('get-and-list--return-projects-with-repositories')
      client.unwrap(
        await client.raw.POST('/api/projects', {
          body: {
            key: 'BETA',
            name: 'Beta Service',
            repositoryUrls: ['https://github.com/acme/beta.git'],
          },
        }),
      )
      client.unwrap(
        await client.raw.POST('/api/projects', {
          body: {
            key: 'ALPHA',
            name: 'Alpha Service',
            repositoryUrls: ['https://github.com/acme/alpha.git'],
          },
        }),
      )

      // Act
      const listed = client.unwrap(await client.raw.GET('/api/projects'))
      const fetched = client.unwrap(
        await client.raw.GET('/api/projects/{key}', { params: { path: { key: 'alpha' } } }),
      )

      // Assert
      expect(listed.projects.map((p) => p.key)).toEqual(['ALPHA', 'BETA'])
      expect(fetched.project.key).toBe('ALPHA')
      expect(fetched.project.gitRemotes.map((r) => r.remoteUrl)).toEqual([
        'https://github.com/acme/alpha',
      ])
    })

    it('should return 404 not_found given an unknown project key', async () => {
      // Arrange
      const { server, client } = await openService('get-project--404-given-unknown-key')

      // Act
      const err = await captureApiError(async () =>
        client.unwrap(
          await client.raw.GET('/api/projects/{key}', { params: { path: { key: 'MISSING' } } }),
        ),
      )
      const rawHttp = await fetch(`${server.apiUrl}/api/projects/MISSING`)

      // Assert
      expect(err.code).toBe('not_found')
      expect(rawHttp.status).toBe(404)
    })
  })

  describe('when linking a Git remote to a project with POST /api/projects/{key}/repositories', () => {
    it('should attach the normalized repository link given an existing project and unlinked URL', async () => {
      // Arrange
      const { client } = await openService('link-repository--attach-normalized-link')
      client.unwrap(
        await client.raw.POST('/api/projects', {
          body: { key: 'PLATFORM', name: 'Platform', repositoryUrls: [] },
        }),
      )

      // Act
      const firstLink = client.unwrap(
        await client.raw.POST('/api/projects/{key}/repositories', {
          params: { path: { key: 'platform' } },
          body: { remoteUrl: 'git@github.com:acme/platform-web.git' },
        }),
      )
      const idempotentLink = client.unwrap(
        await client.raw.POST('/api/projects/{key}/repositories', {
          params: { path: { key: 'PLATFORM' } },
          body: { remoteUrl: 'https://github.com/acme/platform-web' },
        }),
      )

      // Assert
      expect(firstLink.repository.remoteUrl).toBe('https://github.com/acme/platform-web')
      expect(idempotentLink.repository.id).toBe(firstLink.repository.id)
    })

    it('should return 409 already_exists given a URL already linked to another project in the same workspace', async () => {
      // Arrange
      const { server, client } = await openService(
        'link-repository--409-given-url-linked-to-another-project',
      )
      client.unwrap(
        await client.raw.POST('/api/projects', {
          body: {
            key: 'ONE',
            name: 'Project One',
            repositoryUrls: ['https://github.com/acme/shared-repo.git'],
          },
        }),
      )
      client.unwrap(
        await client.raw.POST('/api/projects', {
          body: { key: 'TWO', name: 'Project Two', repositoryUrls: [] },
        }),
      )

      // Act
      const err = await captureApiError(async () =>
        client.unwrap(
          await client.raw.POST('/api/projects/{key}/repositories', {
            params: { path: { key: 'TWO' } },
            body: { remoteUrl: 'git@github.com:acme/shared-repo.git' },
          }),
        ),
      )
      const conflictHttp = await fetch(`${server.apiUrl}/api/projects/TWO/repositories`, {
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
