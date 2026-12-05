import { afterEach, describe, expect, it } from 'bun:test'
import {
  ACTIVE_API_VERSION,
  API_HEADERS,
  createDifflabClient,
  DifflabUpgradeRequiredError,
} from 'difflab-client-ts'
import { createE2EContext, type E2ETestContext } from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
let activeCtx: E2ETestContext | null = null

async function openContext(label: string): Promise<E2ETestContext> {
  const ctx = await createE2EContext('web', 'versioning', label)
  activeCtx = ctx
  return ctx
}

// Tests -----------------------------------------------------------------------
describe('given apps/difflab-web with configured version bounds', () => {
  it('when sending a request without x-difflab-api-version, then it defaults to the active API version and returns version headers', async () => {
    // Arrange
    const ctx = await openContext('default-api-version-headers')
    const server = await ctx.startApiServer({
      mode: 'local',
      env: {
        DIFFLAB_MIN_CLIENT_VERSION: '0.16.0',
        DIFFLAB_LATEST_CLIENT_VERSION: '0.18.0',
      },
    })

    // Act
    const response = await fetch(`${server.apiUrl}/api/workspaces`)

    // Assert
    expect(response.status).toBe(200)
    expect(response.headers.get(API_HEADERS.apiVersion)).toBe(ACTIVE_API_VERSION)
    expect(response.headers.get(API_HEADERS.latestClientVersion)).toBe('0.18.0')
    expect(response.headers.get(API_HEADERS.deprecation)).toBeNull()
  })

  it('when sending a compatible patch within the active pre-1.0 minor range, then it succeeds, while a different minor returns 426', async () => {
    // Arrange
    const ctx = await openContext('semver-breaking-range-negotiation')
    const server = await ctx.startApiServer({ mode: 'local' })

    // Act
    const compatible = await fetch(`${server.apiUrl}/api/workspaces`, {
      headers: { [API_HEADERS.apiVersion]: '0.18.4' },
    })
    const incompatibleMinor = await fetch(`${server.apiUrl}/api/workspaces`, {
      headers: { [API_HEADERS.apiVersion]: '0.19.0' },
    })

    // Assert
    expect(compatible.status).toBe(200)
    expect(compatible.headers.get(API_HEADERS.apiVersion)).toBe('0.18.4')
    expect(incompatibleMinor.status).toBe(426)
  })

  it('when sending the deprecated 2026-11-01 API version header, then it succeeds and returns deprecation and sunset headers', async () => {
    // Arrange
    const ctx = await openContext('deprecated-api-version-headers')
    const server = await ctx.startApiServer({ mode: 'local' })

    // Act
    const response = await fetch(`${server.apiUrl}/api/projects`, {
      headers: { [API_HEADERS.apiVersion]: '2026-11-01' },
    })

    // Assert
    expect(response.status).toBe(200)
    expect(response.headers.get(API_HEADERS.apiVersion)).toBe('2026-11-01')
    expect(response.headers.get(API_HEADERS.deprecation)).toBe('true')
    expect(response.headers.get(API_HEADERS.sunset)).toBeTruthy()
  })

  it('when sending an unsupported x-difflab-api-version header, then it returns 426 Upgrade Required', async () => {
    // Arrange
    const ctx = await openContext('426-unsupported-api-version')
    const server = await ctx.startApiServer({ mode: 'local' })
    const client = createDifflabClient(
      { mode: 'local', apiUrl: server.apiUrl },
      { apiVersion: '1999-01-01' },
    )

    // Act / Assert
    try {
      client.unwrap(await client.raw.GET('/api/projects'))
      throw new Error('Expected DifflabUpgradeRequiredError')
    } catch (error) {
      expect(error).toBeInstanceOf(DifflabUpgradeRequiredError)
      const upgradeErr = error as DifflabUpgradeRequiredError
      expect(upgradeErr.status).toBe(426)
      expect(upgradeErr.supportedApiVersions).toContain(ACTIVE_API_VERSION)
    }
  })

  it('when calling the API with an outdated client version, then it returns 426 Upgrade Required', async () => {
    // Arrange
    const ctx = await openContext('426-outdated-client-version')
    const server = await ctx.startApiServer({
      mode: 'local',
      env: {
        DIFFLAB_MIN_CLIENT_VERSION: '0.20.0',
        DIFFLAB_LATEST_CLIENT_VERSION: '0.21.0',
      },
    })
    const client = createDifflabClient({
      mode: 'local',
      apiUrl: server.apiUrl,
      clientVersion: '0.16.0',
    })

    // Act / Assert
    try {
      client.unwrap(await client.raw.GET('/api/projects'))
      throw new Error('Expected DifflabUpgradeRequiredError')
    } catch (error) {
      expect(error).toBeInstanceOf(DifflabUpgradeRequiredError)
      const upgradeErr = error as DifflabUpgradeRequiredError
      expect(upgradeErr.minClientVersion).toBe('0.20.0')
      expect(upgradeErr.latestClientVersion).toBe('0.21.0')
    }
  })

  it('when fetching the OpenAPI contract with GET /api/openapi, then it serves the generated OpenAPI 3.1 document', async () => {
    // Arrange
    const ctx = await openContext('serve-openapi')
    const server = await ctx.startApiServer({ mode: 'local' })

    // Act
    const response = await fetch(`${server.apiUrl}/api/openapi`)
    const doc = (await response.json()) as { openapi: string; paths: Record<string, unknown> }

    // Assert
    expect(response.status).toBe(200)
    expect(doc.openapi).toBe('3.1.0')
    expect(Object.keys(doc.paths)).toContain('/api/workspaces')
    expect(Object.keys(doc.paths)).toContain('/api/organizations')
    expect(Object.keys(doc.paths)).toContain('/api/projects')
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
