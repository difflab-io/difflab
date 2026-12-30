import { Database } from 'bun:sqlite'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { createDifflabClient } from 'difflab-client-ts'
import pg from 'pg'
import { lstatOrNull } from 'utils/fsx'
import {
  createUnmigratedNonLegacySqlite,
  seedLegacyDatabase,
  sha256File,
} from '../common/fixtures.js'
import {
  createE2EContext,
  isTcpPortListening,
  reserveFreePort,
  type E2ETestContext,
} from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
let activeCtx: E2ETestContext | null = null

async function setupTestCase(outputDirName: string): Promise<E2ETestContext> {
  const ctx = await createE2EContext('web', 'migrations', outputDirName)
  activeCtx = ctx
  return ctx
}

// Tests -----------------------------------------------------------------------
describe('when starting difflab-web', () => {
  it('should create local.sqlite and apply shared migrations given no database exists', async () => {
    // Arrange
    const ctx = await setupTestCase('create-local-sqlite')

    // Act
    const server = await ctx.startApiServer({ mode: 'local' })
    const client = createDifflabClient({ mode: 'local', apiUrl: server.apiUrl })
    const listResponse = client.unwrap(await client.raw.GET('/api/workspaces'))
    await server.stop()

    // Assert
    const localDbPath = join(ctx.difflabHome, 'local.sqlite')
    expect(await lstatOrNull(localDbPath)).not.toBeNull()
    expect(listResponse.workspaces).toEqual([])
    expect(readSqliteMigrationNames(localDbPath)).toEqual([
      '0001_initial',
      '0004_projects_to_workspaces',
      '0007_workspace_visibility_local',
      '0009_workspace_appearance',
      '0011_flow_runs',
      '0013_flow_ownership_and_model_usage',
      '0015_metrics_catalogs',
      '0017_sandbox_runners_and_dispatch_queue',
      '0019_dispatch_job_branch',
      '0021_flow_runs_runtime_columns',
      '0023_webhooks_outbox',
    ])
  })

  describe('given a legacy v0.13.0 difflab.sqlite exists without local.sqlite', () => {
    it('should create local.sqlite and import legacy projects and repository links', async () => {
      // Arrange
      const ctx = await setupTestCase('import-legacy-projects')
      const legacyPath = join(ctx.difflabHome, 'difflab.sqlite')
      await seedLegacyDatabase(legacyPath, [
        {
          key: 'LEGACY',
          name: 'Legacy Imported Project',
          origins: ['git@github.com:acme/legacy-service.git'],
        },
      ])

      // Act
      const server = await ctx.startApiServer({ mode: 'local' })
      const client = createDifflabClient({ mode: 'local', apiUrl: server.apiUrl })
      const { workspaces } = client.unwrap(await client.raw.GET('/api/workspaces'))

      // Assert
      expect(await lstatOrNull(join(ctx.difflabHome, 'local.sqlite'))).not.toBeNull()
      expect(workspaces).toHaveLength(1)
      expect(workspaces[0]?.key).toBe('LEGACY')
      expect(workspaces[0]?.name).toBe('Legacy Imported Project')
      expect(workspaces[0]?.gitRemotes.map((repo) => repo.remoteUrl)).toEqual([
        'https://github.com/acme/legacy-service',
      ])
    })

    it('should leave difflab.sqlite byte-identical', async () => {
      // Arrange
      const ctx = await setupTestCase('preserve-legacy-sqlite')
      const legacyPath = join(ctx.difflabHome, 'difflab.sqlite')
      const beforeSha = await seedLegacyDatabase(legacyPath, [
        {
          key: 'FROZEN',
          name: 'Frozen v1 Store',
          origins: ['https://github.com/acme/frozen-repo.git'],
        },
      ])

      // Act
      const server = await ctx.startApiServer({ mode: 'local' })
      const client = createDifflabClient({ mode: 'local', apiUrl: server.apiUrl })
      client.unwrap(
        await client.raw.POST('/api/projects', {
          body: {
            key: 'NEWV2',
            name: 'New v2 Only Project',
            repositoryUrls: ['https://github.com/acme/new-v2-repo.git'],
          },
        }),
      )
      await server.stop()

      // Assert
      const afterSha = await sha256File(legacyPath)
      expect(afterSha).toBe(beforeSha)
    })
  })

  it('should start cleanly without re-seeding given local.sqlite already has applied migrations', async () => {
    // Arrange
    const ctx = await setupTestCase('reuse-migrated-local-sqlite')
    const firstServer = await ctx.startApiServer({ mode: 'local' })
    const firstClient = createDifflabClient({ mode: 'local', apiUrl: firstServer.apiUrl })
    firstClient.unwrap(
      await firstClient.raw.POST('/api/projects', {
        body: { key: 'ALPHA', name: 'Alpha Project', repositoryUrls: [] },
      }),
    )
    await firstServer.stop()

    await seedLegacyDatabase(join(ctx.difflabHome, 'difflab.sqlite'), [
      { key: 'LATEV1', name: 'Added Later In v1' },
    ])

    // Act
    const secondServer = await ctx.startApiServer({ mode: 'local' })
    const secondClient = createDifflabClient({ mode: 'local', apiUrl: secondServer.apiUrl })
    const { projects } = secondClient.unwrap(await secondClient.raw.GET('/api/projects'))

    // Assert
    expect(projects.map((project) => project.key)).toEqual(['ALPHA'])
  })

  describe('given a non-legacy database with no existing migrations', () => {
    it('should exit nonzero and log the schema error to api.log', async () => {
      // Arrange
      const ctx = await setupTestCase('unmigrated-db-exits-nonzero')
      createUnmigratedNonLegacySqlite(join(ctx.difflabHome, 'local.sqlite'))

      // Act
      const failure = await ctx.startApiExpectingFailure({ mode: 'local' })

      // Assert
      expect(failure.exitCode).not.toBe(0)
      expect(failure.log).toContain('Database schema is not initialized')
    })

    it('should bind no TCP port', async () => {
      // Arrange
      const ctx = await setupTestCase('unmigrated-db-binds-no-port')
      const port = await reserveFreePort()
      createUnmigratedNonLegacySqlite(join(ctx.difflabHome, 'local.sqlite'))

      // Act
      const failure = await ctx.startApiExpectingFailure({ mode: 'local', port })

      // Assert
      expect(failure.exitCode).not.toBe(0)
      expect(await isTcpPortListening(port)).toBe(false)
    })
  })
})

describe('when running difflab-db migrate on PostgreSQL', () => {
  it('should apply shared and cloud migrations in order given an unmigrated database', async () => {
    // Arrange
    const ctx = await setupTestCase('migrate-postgresql')
    const pgServer = await ctx.startPostgres()

    // Act
    const migrateResult = await ctx.runApiMigrate({
      DATABASE_URL: pgServer.connectionString,
    })

    // Assert
    expect(migrateResult.exitCode).toBe(0)
    const appliedNames = await readPostgresMigrationNames(pgServer.connectionString)
    expect(appliedNames).toEqual([
      '0001_initial',
      '0002_cloud_tenancy',
      '0003_orgs_and_teams',
      '0004_projects_to_workspaces',
      '0005_org_rls',
      '0006_namespaces_and_visibility',
      '0007_workspace_visibility_local',
      '0008_artifacts_index',
      '0009_workspace_appearance',
      '0010_sandboxes',
      '0011_flow_runs',
      '0012_metrics_rollups_and_attribution',
      '0013_flow_ownership_and_model_usage',
      '0014_flow_run_model_usage_rls',
      '0015_metrics_catalogs',
      '0016_bigint_metrics_columns',
      '0017_sandbox_runners_and_dispatch_queue',
      '0018_sandbox_runners_rls',
      '0019_dispatch_job_branch',
      '0020_user_oidc_identities',
      '0021_flow_runs_runtime_columns',
      '0022_sandbox_connectrpc',
      '0023_webhooks_outbox',
    ])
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
function readSqliteMigrationNames(sqlitePath: string): string[] {
  const raw = new Database(sqlitePath, { readonly: true })
  try {
    const rows = raw
      .query<{ name: string }, []>('SELECT name FROM kysely_migration ORDER BY name ASC')
      .all()
    return rows.map((row) => row.name)
  } finally {
    raw.close()
  }
}

async function readPostgresMigrationNames(connectionString: string): Promise<string[]> {
  const pool = new pg.Pool({ connectionString })
  try {
    const result = await pool.query<{ name: string }>(
      'SELECT name FROM kysely_migration ORDER BY name ASC',
    )
    return result.rows.map((row) => row.name)
  } finally {
    await pool.end()
  }
}
