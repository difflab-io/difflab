import { describe, expect, it } from 'bun:test'
import {
  API_HEADERS,
  createDifflabClient,
  DifflabClientConfigError,
  DifflabUpgradeRequiredError,
} from './index.js'

// Tests -----------------------------------------------------------------------
describe('given createDifflabClient', () => {
  describe('when validating target URLs', () => {
    it('should throw DifflabClientConfigError given an invalid or non-loopback local apiUrl', () => {
      // Arrange / Act / Assert
      expect(() => createDifflabClient({ mode: 'local', apiUrl: 'not-a-valid-url' })).toThrow(
        DifflabClientConfigError,
      )
      expect(() => createDifflabClient({ mode: 'local', apiUrl: 'https://example.com' })).toThrow(
        DifflabClientConfigError,
      )
    })
  })

  describe('given a mock /api/* JSON server', () => {
    it('should ignore unknown extra fields in a project response', async () => {
      // Arrange
      const mockFetch = async () =>
        Response.json(
          {
            projects: [
              {
                workspaceId: 'local',
                key: 'ALPHA',
                name: 'Alpha',
                repositories: [],
                createdAt: '2026-12-01T00:00:00.000Z',
                updatedAt: '2026-12-01T00:00:00.000Z',
                futureServerField: 'ignored-safely',
              },
            ],
            extraRootField: 42,
          },
          { status: 200 },
        )
      const client = createDifflabClient(
        { mode: 'local', apiUrl: 'http://127.0.0.1:9999' },
        { fetch: mockFetch },
      )

      // Act
      const data = client.unwrap(await client.raw.GET('/api/projects'))

      // Assert
      expect(data.projects).toHaveLength(1)
      expect(data.projects[0]?.key).toBe('ALPHA')
    })

    it('should throw DifflabUpgradeRequiredError with metadata when server returns 426', async () => {
      // Arrange
      const mockFetch = async () =>
        Response.json(
          {
            error: {
              code: 'upgrade_required',
              message: 'Client version 0.1.0 is below minimum supported 0.2.0',
              minClientVersion: '0.2.0',
              supportedApiVersions: ['2026-11-01'],
              latestClientVersion: '0.3.0',
            },
          },
          { status: 426 },
        )
      const client = createDifflabClient(
        { mode: 'remote', apiUrl: 'https://app.difflab.io', clientVersion: '0.1.0' },
        { fetch: mockFetch },
      )

      // Act / Assert
      try {
        client.unwrap(await client.raw.GET('/api/projects'))
        throw new Error('Expected DifflabUpgradeRequiredError')
      } catch (error) {
        expect(error).toBeInstanceOf(DifflabUpgradeRequiredError)
        const upgradeErr = error as DifflabUpgradeRequiredError
        expect(upgradeErr.status).toBe(426)
        expect(upgradeErr.minClientVersion).toBe('0.2.0')
        expect(upgradeErr.supportedApiVersions).toEqual(['2026-11-01'])
        expect(upgradeErr.latestClientVersion).toBe('0.3.0')
      }
    })

    it('should emit one non-blocking update notice and deprecation notice from response headers', async () => {
      // Arrange
      const notices: string[] = []
      const mockFetch = async () =>
        Response.json(
          { projects: [] },
          {
            status: 200,
            headers: {
              [API_HEADERS.latestClientVersion]: '0.18.0',
              [API_HEADERS.deprecation]: 'true',
              [API_HEADERS.sunset]: 'Wed, 01 Apr 2027 00:00:00 GMT',
            },
          },
        )
      const client = createDifflabClient(
        { mode: 'remote', apiUrl: 'https://app.difflab.io', clientVersion: '0.16.0' },
        {
          fetch: mockFetch,
          onNotice: (msg) => notices.push(msg),
        },
      )

      // Act
      client.unwrap(await client.raw.GET('/api/projects'))
      client.unwrap(await client.raw.GET('/api/projects'))

      // Assert
      expect(notices).toHaveLength(2)
      expect(notices[0]).toContain('0.18.0')
      expect(notices[1]).toContain('deprecated')
      expect(notices[1]).toContain('2027')
    })
  })
})
