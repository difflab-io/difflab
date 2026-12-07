import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import {
  DEFAULT_DIFFLAB_API_URL,
  DifflabConfigError,
  InvalidRepoConfig,
  deleteStoredCredentials,
  loadDifflabConfig,
  readRepoConfig,
  readStoredCredentials,
  writeRepoConfig,
  writeStoredCredentials,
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
describe('given environment configuration', () => {
  it('when invalid variables are provided, then all issues are reported in one error', () => {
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

  describe('when storage environment variables are configured', () => {
    it('then provider defaults to none in local mode', () => {
      // Arrange / Act
      const config = loadDifflabConfig({ env: { DIFFLAB_MODE: 'local' } })

      // Assert
      expect(config.storage).toEqual({ provider: 'none' })
    })

    it('then S3 configuration parses with custom endpoint and path style', () => {
      // Arrange
      const env = {
        DIFFLAB_STORAGE_PROVIDER: 's3',
        DIFFLAB_STORAGE_BUCKET: 'difflab-dev',
        DIFFLAB_STORAGE_ENDPOINT: 'http://127.0.0.1:9000',
        DIFFLAB_STORAGE_ACCESS_KEY_ID: 'minioadmin',
        DIFFLAB_STORAGE_SECRET_ACCESS_KEY: 'minioadmin',
      }

      // Act
      const config = loadDifflabConfig({ env })

      // Assert
      expect(config.storage).toEqual({
        provider: 's3',
        s3: {
          bucket: 'difflab-dev',
          region: 'us-east-1',
          endpoint: 'http://127.0.0.1:9000',
          accessKeyId: 'minioadmin',
          secretAccessKey: 'minioadmin',
          forcePathStyle: true,
        },
      })
    })

    it('then S3 without bucket throws DifflabConfigError', () => {
      // Arrange / Act / Assert
      expect(() => loadDifflabConfig({ env: { DIFFLAB_STORAGE_PROVIDER: 's3' } })).toThrow(
        DifflabConfigError,
      )
    })

    it('then GCS configuration parses with bucket', () => {
      // Arrange / Act
      const config = loadDifflabConfig({
        env: { DIFFLAB_STORAGE_PROVIDER: 'gcs', DIFFLAB_STORAGE_BUCKET: 'difflab-saas' },
      })

      // Assert
      expect(config.storage.provider).toBe('gcs')
      if (config.storage.provider === 'gcs') {
        expect(config.storage.gcs.bucket).toBe('difflab-saas')
      }
    })
  })

  describe('when OIDC auth is selected', () => {
    it('then missing OIDC variables are reported together in one error', () => {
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

    it('then typed OIDC configuration is resolved when complete', () => {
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

  describe('when resolving remote API and organization scope', () => {
    it('then remote apiUrl defaults to DEFAULT_DIFFLAB_API_URL when DIFFLAB_MODE is unset', () => {
      // Arrange / Act
      const config = loadDifflabConfig({ env: {} })

      // Assert
      expect(config.remote).toEqual({
        apiUrl: DEFAULT_DIFFLAB_API_URL,
        token: undefined,
        organizationId: undefined,
      })
    })

    it('then remote is null in offline local mode without DIFFLAB_API_URL', () => {
      // Arrange / Act
      const config = loadDifflabConfig({ env: { DIFFLAB_MODE: 'local' } })

      // Assert
      expect(config.remote).toBeNull()
      expect(config.authProvider).toBe('local')
    })

    it('then DIFFLAB_ORG takes precedence over deprecated DIFFLAB_WORKSPACE', () => {
      // Arrange
      const env = {
        DIFFLAB_API_URL: 'http://127.0.0.1:4321',
        DIFFLAB_API_TOKEN: 'secret-token',
        DIFFLAB_ORG: 'acme-org',
        DIFFLAB_WORKSPACE: 'legacy-ws',
        DIFFLAB_MIN_CLIENT_VERSION: '0.16.0',
        DIFFLAB_LATEST_CLIENT_VERSION: '0.17.0',
      }

      // Act
      const config = loadDifflabConfig({ env })

      // Assert
      expect(config.remote).toEqual({
        apiUrl: 'http://127.0.0.1:4321',
        token: 'secret-token',
        organizationId: 'acme-org',
      })
      expect(config.authProvider).toBe('token')
      expect(config.minClientVersion).toBe('0.16.0')
      expect(config.latestClientVersion).toBe('0.17.0')
    })

    it('then deprecated DIFFLAB_WORKSPACE falls back cleanly when DIFFLAB_ORG is unset', () => {
      // Arrange
      const env = {
        DIFFLAB_API_URL: 'http://127.0.0.1:4321',
        DIFFLAB_WORKSPACE: 'legacy-org',
      }

      // Act
      const config = loadDifflabConfig({ env })

      // Assert
      expect(config.remote).toEqual({
        apiUrl: 'http://127.0.0.1:4321',
        token: undefined,
        organizationId: 'legacy-org',
        deprecatedWorkspaceEnv: true,
      })
    })
  })
})

describe('given repository manifest compatibility', () => {
  it('when reading a legacy v1 manifest by default, then it atomically auto-migrates difflab.yaml to v2', async () => {
    // Arrange
    await writeFile(join(repo, 'difflab.yaml'), 'schemaVersion: 1\nproject:\n  id: DIFFLAB\n')

    // Act
    const loaded = await readRepoConfig(repo)

    // Assert
    expect(loaded).toEqual({
      schemaVersion: 2,
      workspace: { id: 'DIFFLAB' },
      legacyProjectSchema: false,
    })
    const onDisk = await readFile(join(repo, 'difflab.yaml'), 'utf8')
    expect(onDisk).toContain('schemaVersion: 2')
    expect(onDisk).toContain('workspace:')
  })

  it('when reading a legacy v1 manifest with autoMigrate: false, then workspace.id resolves without mutating disk', async () => {
    // Arrange
    const original = 'schemaVersion: 1\nproject:\n  id: DIFFLAB\n'
    await writeFile(join(repo, 'difflab.yaml'), original)

    // Act
    const loaded = await readRepoConfig(repo, { autoMigrate: false })

    // Assert
    expect(loaded).toEqual({
      schemaVersion: 1,
      workspace: { id: 'DIFFLAB' },
      legacyProjectSchema: true,
    })
    expect(await readFile(join(repo, 'difflab.yaml'), 'utf8')).toBe(original)
  })

  it('when auto-migrating a v1 manifest fails on a read-only directory, then the original file stays intact and warns with repair guidance', async () => {
    // Arrange
    const original = 'schemaVersion: 1\nproject:\n  id: DIFFLAB\n'
    await writeFile(join(repo, 'difflab.yaml'), original)
    await chmod(repo, 0o555)
    const warnings: string[] = []

    // Act
    let loaded
    try {
      loaded = await readRepoConfig(repo, { onMigrationWarning: (msg) => warnings.push(msg) })
    } finally {
      await chmod(repo, 0o755)
    }

    // Assert
    expect(loaded).toEqual({
      schemaVersion: 1,
      workspace: { id: 'DIFFLAB' },
      legacyProjectSchema: true,
    })
    expect(await readFile(join(repo, 'difflab.yaml'), 'utf8')).toBe(original)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('/difflab-doctor --fix')
  })

  it('when writing and reading a current v2 manifest, then workspace.id resolves without legacy flag', async () => {
    // Arrange / Act
    await writeRepoConfig({ schemaVersion: 2, workspace: { id: 'DIFFLAB' } }, repo)
    const loaded = await readRepoConfig(repo)

    // Assert
    expect(loaded).toEqual({
      schemaVersion: 2,
      workspace: { id: 'DIFFLAB' },
      legacyProjectSchema: false,
    })
  })

  it('when overwriting a legacy v1 manifest with overwrite: true, then it atomically upgrades to v2', async () => {
    // Arrange
    await writeFile(join(repo, 'difflab.yaml'), 'schemaVersion: 1\nproject:\n  id: DIFFLAB\n')

    // Act
    await writeRepoConfig({ schemaVersion: 2, workspace: { id: 'DIFFLAB' } }, repo, {
      overwrite: true,
    })
    const loaded = await readRepoConfig(repo)

    // Assert
    expect(loaded?.schemaVersion).toBe(2)
    expect(loaded?.legacyProjectSchema).toBe(false)
  })

  it('when YAML is malformed, then InvalidRepoConfig is raised', async () => {
    // Arrange
    await writeFile(join(repo, 'difflab.yaml'), 'schemaVersion: [')

    // Act / Assert
    await expect(readRepoConfig(repo)).rejects.toBeInstanceOf(InvalidRepoConfig)
  })

  it('when manifest fields are invalid, then all schema issues are grouped in one InvalidRepoConfig', async () => {
    // Arrange
    await writeFile(
      join(repo, 'difflab.yaml'),
      'schemaVersion: 3\nworkspace:\n  id: bad\nextra: true\n',
    )

    // Act / Assert
    try {
      await readRepoConfig(repo)
      throw new Error('expected InvalidRepoConfig')
    } catch (error) {
      expect(error).toBeInstanceOf(InvalidRepoConfig)
      expect((error as Error).message).toContain('schemaVersion')
      expect((error as Error).message).toContain('workspace.id')
      expect((error as Error).message).toContain('Unrecognized key')
    }
  })
})

describe('given stored CLI credentials in credentials.json', () => {
  it('when credentials are written, then mode is 0600 and loadDifflabConfig falls back to them with zero env vars', async () => {
    // Arrange
    const stateRoot = join(temp, 'state')
    const file = await writeStoredCredentials(stateRoot, {
      apiUrl: 'https://difflab.example.com',
      token: 'signed-cli-jwt',
      organizationId: 'org-uuid-1',
      handle: 'alice',
      email: 'alice@example.com',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    })

    // Act
    const fileStat = await stat(file)
    const config = loadDifflabConfig({ root: stateRoot, env: {} })
    const overridden = loadDifflabConfig({
      root: stateRoot,
      env: {
        DIFFLAB_API_URL: 'https://override.example.com',
        DIFFLAB_API_TOKEN: 'override-token',
        DIFFLAB_ORG: 'override-org',
      },
    })

    // Assert
    expect(fileStat.mode & 0o777).toBe(0o600)
    expect(config.remote).toEqual({
      apiUrl: 'https://difflab.example.com',
      token: 'signed-cli-jwt',
      organizationId: 'alice',
    })
    expect(overridden.remote).toEqual({
      apiUrl: 'https://override.example.com',
      token: 'override-token',
      organizationId: 'override-org',
    })
  })

  it('when stored credentials are expired or deleted, then readStoredCredentials returns null', async () => {
    // Arrange
    const stateRoot = join(temp, 'state-expired')
    await writeStoredCredentials(stateRoot, {
      apiUrl: 'https://difflab.example.com',
      token: 'expired-jwt',
      expiresAt: new Date(Date.now() - 5_000).toISOString(),
    })

    // Act / Assert
    expect(readStoredCredentials(stateRoot)).toBeNull()
    expect(await deleteStoredCredentials(stateRoot)).toBe(true)
    expect(await deleteStoredCredentials(stateRoot)).toBe(false)
  })
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  await rm(temp, { recursive: true, force: true })
})
