import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import {
  DEFAULT_DIFFLAB_API_URL,
  DifflabConfigError,
  InvalidRepoConfig,
  loadDifflabConfig,
  readRepoConfig,
} from './index.js'

// Setup -----------------------------------------------------------------------
let temp: string
let repo: string
beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), 'difflab-config-'))
  repo = join(temp, 'repo')
  await mkdir(repo)
})

// Tests -----------------------------------------------------------------------
describe('loadDifflabConfig', () => {
  it('should validate all environment variables in one pass and report bulk errors', () => {
    // Arrange
    const badEnv = { DIFFLAB_MODE: 'invalid', PORT: '99999' }

    // Act / Assert
    try {
      loadDifflabConfig({ env: badEnv })
      throw new Error('expected DifflabConfigError')
    } catch (error) {
      expect(error).toBeInstanceOf(DifflabConfigError)
      expect((error as Error).message).toContain('DIFFLAB_MODE')
      expect((error as Error).message).toContain('PORT')
    }
  })

  describe('given DIFFLAB_AUTH_PROVIDER=oidc', () => {
    it('should reject with all missing OIDC variables in one error', () => {
      // Arrange
      const env = { DIFFLAB_AUTH_PROVIDER: 'oidc' }

      // Act / Assert
      try {
        loadDifflabConfig({ env })
        throw new Error('expected DifflabConfigError')
      } catch (error) {
        expect(error).toBeInstanceOf(DifflabConfigError)
        expect((error as Error).message).toContain('OIDC_ISSUER_URL')
        expect((error as Error).message).toContain('OIDC_CLIENT_ID')
        expect((error as Error).message).toContain('OIDC_CLIENT_SECRET')
        expect((error as Error).message).toContain('SESSION_SECRET')
      }
    })

    it('should parse typed OIDC configuration when all variables are provided', () => {
      // Arrange
      const env = {
        DIFFLAB_MODE: 'cloud',
        DIFFLAB_AUTH_PROVIDER: 'oidc',
        OIDC_ISSUER_URL: 'https://idp.example.com',
        OIDC_CLIENT_ID: 'difflab-web',
        OIDC_CLIENT_SECRET: 'super-secret',
        SESSION_SECRET: 'session-secret-32-bytes-minimum!!',
      }

      // Act
      const config = loadDifflabConfig({ env })

      // Assert
      expect(config.authProvider).toBe('oidc')
      expect(config.oidc).toEqual({
        issuerUrl: 'https://idp.example.com',
        clientId: 'difflab-web',
        clientSecret: 'super-secret',
        sessionSecret: 'session-secret-32-bytes-minimum!!',
      })
    })
  })

  describe('given remote API URL and local mode resolution', () => {
    it('should default remote apiUrl to DEFAULT_DIFFLAB_API_URL when DIFFLAB_MODE is unset', () => {
      // Arrange / Act
      const config = loadDifflabConfig({ env: {} })

      // Assert
      expect(config.remote).toEqual({
        apiUrl: DEFAULT_DIFFLAB_API_URL,
        token: undefined,
        workspaceId: undefined,
      })
    })

    it('should return null remote when DIFFLAB_MODE=local and DIFFLAB_API_URL is unset', () => {
      // Arrange / Act
      const config = loadDifflabConfig({ env: { DIFFLAB_MODE: 'local' } })

      // Assert
      expect(config.remote).toBeNull()
      expect(config.authProvider).toBe('local')
    })

    it('should honor DIFFLAB_API_URL override and version env vars', () => {
      // Arrange
      const env = {
        DIFFLAB_API_URL: 'http://127.0.0.1:4321',
        DIFFLAB_API_TOKEN: 'secret-token',
        DIFFLAB_WORKSPACE: 'ws-dev',
        DIFFLAB_MIN_CLIENT_VERSION: '0.16.0',
        DIFFLAB_LATEST_CLIENT_VERSION: '0.17.0',
      }

      // Act
      const config = loadDifflabConfig({ env })

      // Assert
      expect(config.remote).toEqual({
        apiUrl: 'http://127.0.0.1:4321',
        token: 'secret-token',
        workspaceId: 'ws-dev',
      })
      expect(config.authProvider).toBe('token')
      expect(config.minClientVersion).toBe('0.16.0')
      expect(config.latestClientVersion).toBe('0.17.0')
    })
  })
})

describe('readRepoConfig', () => {
  it('should report malformed YAML as InvalidRepoConfig', async () => {
    // Arrange
    await writeFile(join(repo, 'difflab.yaml'), 'schemaVersion: [')

    // Act / Assert
    await expect(readRepoConfig(repo)).rejects.toBeInstanceOf(InvalidRepoConfig)
  })

  it('should group all schema issues into one InvalidRepoConfig', async () => {
    // Arrange
    await writeFile(
      join(repo, 'difflab.yaml'),
      'schemaVersion: 2\nproject:\n  id: bad\nextra: true\n',
    )

    // Act / Assert
    try {
      await readRepoConfig(repo)
      throw new Error('expected InvalidRepoConfig')
    } catch (error) {
      expect(error).toBeInstanceOf(InvalidRepoConfig)
      expect((error as Error).message).toContain('schemaVersion')
      expect((error as Error).message).toContain('project.id')
      expect((error as Error).message).toContain('Unrecognized key')
    }
  })
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  await rm(temp, { recursive: true, force: true })
})
