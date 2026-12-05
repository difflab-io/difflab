import { Database } from 'bun:sqlite'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import { afterEach, describe, expect, it } from 'bun:test'
import { Migrator } from 'kysely/migration'
import pg from 'pg'
import { lstatOrNull } from 'utils/fsx'
import { createIsolatedTestHome } from 'utils/testx'
import { migration0001Initial } from '../migrations/0001_initial.js'
import { migration0002CloudTenancy } from '../migrations/0002_cloud_tenancy.js'
import {
  DifflabDb,
  MigrationError,
  OrganizationConflictError,
  TeamConflictError,
  WorkspaceConflictError,
  type DatabaseConfig,
} from './index.js'

// Setup -----------------------------------------------------------------------
const cleanups: Array<() => Promise<void>> = []

// Tests -----------------------------------------------------------------------
describe('given database schema setup and upgrade paths', () => {
  describe('when preparing a local SQLite database', () => {
    it('then only shared workspace tables exist and cloud tenancy tables are omitted', async () => {
      // Arrange
      const config = await openSqliteConfig()

      // Act
      await DifflabDb.migrate(config)

      // Assert
      const raw = new Database(config.path, { readonly: true })
      const tableNames = raw
        .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((row) => row.name)
      raw.close()
      expect(tableNames).toContain('workspaces')
      expect(tableNames).toContain('git_remotes')
      expect(tableNames).not.toContain('projects')
      expect(tableNames).not.toContain('organizations')
      expect(tableNames).not.toContain('teams')
      expect(tableNames).not.toContain('users')
    })

    it('then opening an existing local database with pending updates auto-upgrades and preserves workspaces', async () => {
      // Arrange
      const testHome = await createIsolatedTestHome('difflab-db-sqlite-upgrade-')
      cleanups.push(testHome.cleanup)
      const dbPath = join(testHome.home, 'local.sqlite')
      const legacyKysely = await DifflabDb.connect(
        { dialect: 'sqlite', path: dbPath },
        { createSqlite: true },
      )
      expect(legacyKysely).not.toBeNull()
      const legacyMigrator = new Migrator({
        db: legacyKysely!,
        provider: {
          async getMigrations() {
            return { [migration0001Initial.name]: migration0001Initial.migration }
          },
        },
      })
      await legacyMigrator.migrateToLatest()
      await legacyKysely!.destroy()

      const raw = new Database(dbPath)
      raw
        .query(
          "INSERT INTO projects (id, workspace_id, key, name, created_by_user_id, created_at) VALUES ('p1', 'local', 'CORE', 'Core Work', NULL, '2026-01-01T00:00:00.000Z')",
        )
        .run()
      raw
        .query(
          "INSERT INTO git_remotes (id, workspace_id, project_id, project_key, remote_url, slug, created_by_user_id, created_at) VALUES ('r1', 'local', 'p1', 'CORE', 'https://github.com/acme/core', 'github.com--acme--core', NULL, '2026-01-01T00:00:00.000Z')",
        )
        .run()
      raw.close()

      // Act
      const db = await DifflabDb.open({ mode: 'local', stateDir: testHome.home })
      cleanups.push(() => db.close())
      const workspaces = await db.workspaces.listWorkspaces()

      // Assert
      expect(workspaces).toHaveLength(1)
      expect(workspaces[0]?.key).toBe('CORE')
      expect(workspaces[0]?.organizationId).toBe('local')
      expect(workspaces[0]?.gitRemotes[0]?.remoteUrl).toBe('https://github.com/acme/core')
    })
  })

  describe('when preparing a cloud PostgreSQL database', () => {
    it('then organizations, teams, users, and workspaces tables are created', async () => {
      // Arrange
      const config = await openPostgresConfig()

      // Act
      await DifflabDb.migrate(config)

      // Assert
      const pool = new pg.Pool({ connectionString: config.connectionString })
      const tables = await pool.query<{ tablename: string }>(
        "SELECT tablename FROM pg_tables WHERE schemaname = 'public'",
      )
      await pool.end()
      const names = tables.rows.map((row) => row.tablename)
      expect(names).toEqual(
        expect.arrayContaining([
          'organizations',
          'organization_members',
          'teams',
          'team_members',
          'users',
          'workspaces',
          'git_remotes',
        ]),
      )
      expect(names).not.toContain('projects')
    })

    it('then upgrading from legacy cloud tenancy preserves data and backfills default teams', async () => {
      // Arrange
      const config = await openPostgresConfig()
      const legacyKysely = await DifflabDb.connect(config)
      expect(legacyKysely).not.toBeNull()
      const legacyMigrator = new Migrator({
        db: legacyKysely!,
        provider: {
          async getMigrations() {
            return {
              [migration0001Initial.name]: migration0001Initial.migration,
              [migration0002CloudTenancy.name]: migration0002CloudTenancy.migration,
            }
          },
        },
      })
      await legacyMigrator.migrateToLatest()
      await legacyKysely!.destroy()

      const pool = new pg.Pool({ connectionString: config.connectionString })
      await pool.query(
        "INSERT INTO workspaces (id, slug, name, created_at) VALUES ('org-1', 'acme', 'Acme Inc', '2026-01-01T00:00:00.000Z')",
      )
      await pool.query(
        "INSERT INTO users (id, email, display_name, created_at) VALUES ('u-1', 'alice@acme.dev', 'Alice', '2026-01-01T00:00:00.000Z')",
      )
      await pool.query(
        "INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES ('org-1', 'u-1', 'owner', '2026-01-01T00:00:00.000Z')",
      )
      await pool.query(
        "INSERT INTO projects (id, workspace_id, key, name, created_by_user_id, created_at) VALUES ('p-1', 'org-1', 'CORE', 'Core', 'u-1', '2026-01-01T00:00:00.000Z')",
      )
      await pool.query(
        "INSERT INTO git_remotes (id, workspace_id, project_id, project_key, remote_url, slug, created_by_user_id, created_at) VALUES ('r-1', 'org-1', 'p-1', 'CORE', 'https://github.com/acme/core', 'github.com--acme--core', 'u-1', '2026-01-01T00:00:00.000Z')",
      )
      await pool.end()

      // Act
      await DifflabDb.migrate(config)
      const db = await DifflabDb.fromConfig(config)
      cleanups.push(() => db.close())

      // Assert
      const org = await db.organizations.getOrganizationBySlug('acme')
      expect(org?.id).toBe('org-1')
      const defaultTeam = await db.teams.getDefaultTeam('org-1')
      expect(defaultTeam.isDefault).toBe(true)
      const teamMembers = await db.teams.listTeamMembers(defaultTeam.id)
      expect(teamMembers.map((m) => m.userId)).toEqual(['u-1'])
      const workspaces = await db.workspaces.listWorkspaces({
        organizationId: 'org-1',
        userId: 'u-1',
      })
      expect(workspaces).toHaveLength(1)
      expect(workspaces[0]?.key).toBe('CORE')
      expect(workspaces[0]?.gitRemotes[0]?.remoteUrl).toBe('https://github.com/acme/core')
    })

    it('then db modules do not statically import bun:sqlite or legacy adapters', async () => {
      // Arrange
      const dbSource = await Bun.file(new URL('./db.ts', import.meta.url)).text()
      const seedSource = await Bun.file(new URL('./legacy-seed.ts', import.meta.url)).text()

      // Act / Assert
      expect(dbSource).not.toMatch(/^import .*kysely-bun-worker/m)
      expect(dbSource).not.toMatch(/^import .*bun:sqlite/m)
      expect(seedSource).not.toMatch(/^import .*difflab-db-legacy/m)
    })
  })

  describe('when opening an uninitialized SQLite path via fromConfig', () => {
    it('then it rejects without creating files', async () => {
      // Arrange
      const testHome = await createIsolatedTestHome('difflab-db-unmigrated-')
      cleanups.push(testHome.cleanup)
      const missingDb = join(testHome.home, 'missing.sqlite')

      // Act / Assert
      await expect(
        DifflabDb.fromConfig({ dialect: 'sqlite', path: missingDb }),
      ).rejects.toBeInstanceOf(MigrationError)
      expect(await lstatOrNull(missingDb)).toBeNull()
    })
  })
})

describe('given organization and team tenancy on PostgreSQL', () => {
  it('when creating an organization with a unique handle, then owner membership and default team are created atomically', async () => {
    // Arrange
    const db = await openMigratedDb('postgres')
    const owner = await db.users.upsertUserByEmail({
      email: 'Founder@Acme.dev',
      displayName: 'Founder',
    })

    // Act
    const created = await db.organizations.createOrganization({
      slug: 'acme-corp',
      name: 'Acme Corp',
      ownerUserId: owner.id,
    })

    // Assert
    expect(created.organization.slug).toBe('acme-corp')
    expect(created.defaultTeam.isDefault).toBe(true)
    expect(created.defaultTeam.organizationId).toBe(created.organization.id)
    const orgs = await db.organizations.listOrganizationsForUser(owner.id)
    expect(orgs.map((o) => o.id)).toEqual([created.organization.id])
    const members = await db.organizations.listMembers(created.organization.id)
    expect(members).toHaveLength(1)
    expect(members[0]?.role).toBe('owner')
    const defaultMembers = await db.teams.listTeamMembers(created.defaultTeam.id)
    expect(defaultMembers.map((m) => m.userId)).toEqual([owner.id])
  })

  it('when creating an organization with a taken handle, then it rejects with conflict', async () => {
    // Arrange
    const db = await openMigratedDb('postgres')
    await db.organizations.createOrganization({ slug: 'acme-corp', name: 'Acme Corp' })

    // Act / Assert
    await expect(
      db.organizations.createOrganization({ slug: 'ACME-CORP', name: 'Duplicate' }),
    ).rejects.toBeInstanceOf(OrganizationConflictError)
  })

  it('when adding custom teams and updating memberships, then custom teams coexist with the default team and createdAt is preserved', async () => {
    // Arrange
    const db = await openMigratedDb('postgres')
    const { organization, defaultTeam } = await db.organizations.createOrganization({
      slug: 'acme-team',
      name: 'Acme Team',
    })
    const user = await db.users.createUser({ email: 'Alice@Example.com', displayName: 'Alice' })
    const initial = await db.organizations.upsertMember({
      organizationId: organization.id,
      userId: user.id,
      role: 'member',
    })

    // Act
    const promoted = await db.organizations.upsertMember({
      organizationId: organization.id,
      userId: user.id,
      role: 'admin',
    })
    const engTeam = await db.teams.createTeam({
      organizationId: organization.id,
      slug: 'engineering',
      name: 'Engineering',
    })
    await db.teams.upsertTeamMember({
      teamId: engTeam.id,
      userId: user.id,
      organizationId: organization.id,
      role: 'lead',
    })

    // Assert
    expect(promoted.role).toBe('admin')
    expect(promoted.createdAt).toBe(initial.createdAt)
    const teams = await db.teams.listTeams(organization.id)
    expect(teams.map((t) => t.slug)).toEqual(['default', 'engineering'])
    expect(teams[0]?.id).toBe(defaultTeam.id)
    const defaultTeamMembers = await db.teams.listTeamMembers(defaultTeam.id)
    expect(defaultTeamMembers.map((m) => m.userId)).toContain(user.id)
    await expect(
      db.teams.createTeam({
        organizationId: organization.id,
        slug: 'engineering',
        name: 'Duplicate',
      }),
    ).rejects.toBeInstanceOf(TeamConflictError)
  })
})

describe('given workspaces and Git remotes across organizations', () => {
  for (const dialect of ['sqlite', 'postgres'] as const) {
    describe(`when workspace ALPHA exists in org-a on ${dialect}`, () => {
      it('then org-b can create the same workspace key and link the same Git remote independently', async () => {
        // Arrange
        const db = await openMigratedDb(dialect)
        const actorA = { organizationId: 'org-a', userId: 'u-1' }
        const actorB = { organizationId: 'org-b', userId: 'u-2' }
        await db.workspaces.createWorkspace(
          'alpha',
          'Alpha A',
          ['git@github.com:acme/shared.git'],
          actorA,
        )

        // Act
        const wsB = await db.workspaces.createWorkspace(
          'ALPHA',
          'Alpha B',
          ['https://github.com/acme/shared'],
          actorB,
        )

        // Assert
        expect(wsB.key).toBe('ALPHA')
        expect(wsB.organizationId).toBe('org-b')
      })

      it('then a duplicate workspace key in org-a is rejected', async () => {
        // Arrange
        const db = await openMigratedDb(dialect)
        const actorA = { organizationId: 'org-a', userId: 'u-1' }
        await db.workspaces.createWorkspace('ALPHA', 'Alpha A', [], actorA)

        // Act / Assert
        await expect(
          db.workspaces.createWorkspace('ALPHA', 'Duplicate', [], actorA),
        ).rejects.toBeInstanceOf(WorkspaceConflictError)
      })

      it('then linking an already-owned Git remote to another workspace in org-a is rejected', async () => {
        // Arrange
        const db = await openMigratedDb(dialect)
        const actorA = { organizationId: 'org-a', userId: 'u-1' }
        await db.workspaces.createWorkspace(
          'ALPHA',
          'Alpha A',
          ['git@github.com:acme/shared.git'],
          actorA,
        )
        await db.workspaces.createWorkspace('BETA', 'Beta A', [], actorA)

        // Act / Assert
        await expect(
          db.gitRemotes.linkGitRemoteToWorkspace(
            'BETA',
            'https://github.com/acme/shared.git',
            actorA,
          ),
        ).rejects.toBeInstanceOf(WorkspaceConflictError)
      })
    })
  }
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()
    await fn?.()
  }
})

// Helpers ---------------------------------------------------------------------
async function openSqliteConfig(): Promise<Extract<DatabaseConfig, { dialect: 'sqlite' }>> {
  const testHome = await createIsolatedTestHome('difflab-db-sqlite-')
  cleanups.push(testHome.cleanup)
  return { dialect: 'sqlite', path: join(testHome.home, 'local.sqlite') }
}

async function openPostgresConfig(): Promise<Extract<DatabaseConfig, { dialect: 'postgres' }>> {
  const pglite = new PGlite()
  await pglite.waitReady
  const server = new PGLiteSocketServer({
    db: pglite,
    host: '127.0.0.1',
    port: 0,
    maxConnections: 15,
  })
  await server.start()
  cleanups.push(async () => {
    await server.stop()
    await pglite.close()
  })
  return {
    dialect: 'postgres',
    connectionString: `postgres://postgres@${server.getServerConn()}/postgres`,
  }
}

async function openMigratedDb(dialect: 'sqlite' | 'postgres'): Promise<DifflabDb> {
  const config = dialect === 'sqlite' ? await openSqliteConfig() : await openPostgresConfig()
  await DifflabDb.migrate(config)
  const db = await DifflabDb.fromConfig(config)
  cleanups.push(() => db.close())
  return db
}
