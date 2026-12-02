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
  const ctx = await createE2EContext('api', 'versioning', label)
  activeCtx = ctx
  return ctx
}

// Tests -----------------------------------------------------------------------
describe('given apps/difflab-web with configured version bounds', () => {
  it('should default missing x-difflab-api-version and return active version headers', async () => {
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
    const response = await fetch(`${server.apiUrl}/api/projects`)

    // Assert
    expect(response.status).toBe(200)
    expect(response.headers.get(API_HEADERS.apiVersion)).toBe(ACTIVE_API_VERSION)
    expect(response.headers.get(API_HEADERS.latestClientVersion)).toBe('0.18.0')
  })

  it('should return 426 Upgrade Required when x-difflab-api-version is unsupported', async () => {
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

  it('should return 426 Upgrade Required when x-difflab-client-version is below minClientVersion', async () => {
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

  it('should serve the generated OpenAPI 3.1 contract at GET /api/openapi.json', async () => {
    // Arrange
    const ctx = await openContext('serve-openapi-json')
    const server = await ctx.startApiServer({ mode: 'local' })

    // Act
    const response = await fetch(`${server.apiUrl}/api/openapi.json`)
    const doc = (await response.json()) as { openapi: string; paths: Record<string, unknown> }

    // Assert
    expect(response.status).toBe(200)
    expect(doc.openapi).toBe('3.1.0')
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
