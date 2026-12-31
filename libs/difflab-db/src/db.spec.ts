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
  OidcUnverifiedEmailLinkError,
  OrganizationConflictError,
  TeamConflictError,
  WorkspaceConflictError,
  WorkspaceTransferForbiddenError,
  WorkspaceValidationError,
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
          'user_oidc_identities',
          'workspaces',
          'git_remotes',
        ]),
      )
      expect(names).not.toContain('projects')
    })

    describe('given an OIDC user provisioned in PostgreSQL', () => {
      it('when signing in with a UUID-formatted IdP subject, then Difflab generates a distinct internal user ID', async () => {
        // Arrange
        const db = await openMigratedDb('postgres')
        const idpUuidSub = '11111111-2222-4333-8444-555555555555'

        // Act
        const user = await db.users.resolveOrProvisionOidcUser({
          oidcIssuer: 'https://auth.cloudvoyant.io/',
          oidcSub: idpUuidSub,
          email: 'Ada@Example.com',
          emailVerified: true,
          displayName: 'Ada Lovelace',
        })

        // Assert
        expect(user.id).not.toBe(idpUuidSub)
        expect(user.email).toBe('ada@example.com')
      })

      it('when the user signs in again after changing email at the same issuer, then Difflab resolves the same internal user ID', async () => {
        // Arrange
        const db = await openMigratedDb('postgres')
        const first = await db.users.resolveOrProvisionOidcUser({
          oidcIssuer: 'https://auth.cloudvoyant.io',
          oidcSub: 'kp_ada_1',
          email: 'ada@old.example.com',
          emailVerified: true,
          displayName: 'Ada Lovelace',
        })

        // Act
        const renamed = await db.users.resolveOrProvisionOidcUser({
          oidcIssuer: 'https://auth.cloudvoyant.io',
          oidcSub: 'kp_ada_1',
          email: 'ada@new.example.com',
          emailVerified: true,
          displayName: 'Ada Lovelace',
        })

        // Assert
        expect(renamed.id).toBe(first.id)
      })

      it('when signing in from a second issuer with a verified matching email, then Difflab re-links to the same internal user ID', async () => {
        // Arrange
        const db = await openMigratedDb('postgres')
        const first = await db.users.resolveOrProvisionOidcUser({
          oidcIssuer: 'https://auth.cloudvoyant.io',
          oidcSub: 'kp_ada_1',
          email: 'ada@example.com',
          emailVerified: true,
          displayName: 'Ada Lovelace',
        })

        // Act
        const reLinked = await db.users.resolveOrProvisionOidcUser({
          oidcIssuer: 'https://auth.difflab.io',
          oidcSub: 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff',
          email: 'ADA@example.com',
          emailVerified: true,
          displayName: 'Ada Lovelace',
        })

        // Assert
        expect(reLinked.id).toBe(first.id)
      })

      it('when an unlinked issuer presents an existing email unverified, then Difflab rejects with OidcUnverifiedEmailLinkError', async () => {
        // Arrange
        const db = await openMigratedDb('postgres')
        await db.users.resolveOrProvisionOidcUser({
          oidcIssuer: 'https://auth.cloudvoyant.io',
          oidcSub: 'kp_ada_1',
          email: 'ada@example.com',
          emailVerified: true,
          displayName: 'Ada Lovelace',
        })

        // Act / Assert
        await expect(
          db.users.resolveOrProvisionOidcUser({
            oidcIssuer: 'https://evil-idp.example.com',
            oidcSub: 'spoofed-sub',
            email: 'ada@example.com',
            emailVerified: false,
            displayName: 'Spoofer',
          }),
        ).rejects.toBeInstanceOf(OidcUnverifiedEmailLinkError)
      })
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

describe('given unified namespaces, local_profile, visibility, and workspace transfer', () => {
  it('when saving local_profile and a public workspace on SQLite, then handle and visibility persist across restarts', async () => {
    // Arrange
    const config = await openSqliteConfig()
    await DifflabDb.migrate(config)
    const db1 = await DifflabDb.fromConfig(config)
    await db1.localProfile.ensureLocalProfile({ name: 'Sid Kapoor', email: 'sid@example.com' })
    await db1.workspaces.createWorkspace(
      'PUBWS',
      'Public Local',
      [],
      { organizationId: 'local', userId: null },
      'public',
    )
    await db1.close()

    // Act
    const db2 = await DifflabDb.fromConfig(config)
    cleanups.push(() => db2.close())
    const profile = await db2.localProfile.getLocalProfile()
    const workspace = await db2.workspaces.getWorkspaceById('PUBWS', {
      organizationId: 'local',
      userId: null,
    })

    // Assert
    expect(profile?.handle).toBe('sid-kapoor')
    expect(profile?.source).toBe('git')
    expect(workspace.visibility).toBe('public')
  })

  it('when creating an org with a reserved slug or an existing personal handle, then it rejects appropriately', async () => {
    // Arrange
    const db = await openMigratedDb('postgres')
    const alice = await db.users.createUser({ email: 'alice@example.com', displayName: 'Alice' })
    await db.organizations.createPersonalAccount({ userId: alice.id, handle: 'alice' })

    // Act / Assert
    await expect(
      db.organizations.createOrganization({ slug: 'wiki', name: 'Reserved Wiki' }),
    ).rejects.toBeInstanceOf(WorkspaceValidationError)
    await expect(
      db.organizations.createOrganization({ slug: 'git', name: 'Reserved Git' }),
    ).rejects.toBeInstanceOf(WorkspaceValidationError)
    await expect(
      db.organizations.createOrganization({ slug: 'alice', name: 'Duplicate Handle' }),
    ).rejects.toBeInstanceOf(OrganizationConflictError)
  })

  it('when creating multiple workspaces under a personal account and transferring one to a team org, then workspace and remotes move atomically', async () => {
    // Arrange
    const db = await openMigratedDb('postgres')
    const alice = await db.users.createUser({ email: 'alice@example.com', displayName: 'Alice' })
    const personal = await db.organizations.createPersonalAccount({
      userId: alice.id,
      handle: 'alice',
    })
    const teamOrg = await db.organizations.createOrganization({
      slug: 'cloudvoyant',
      name: 'Cloudvoyant',
      ownerUserId: alice.id,
    })
    const personalActor = { organizationId: personal.organization.id, userId: alice.id }
    await db.workspaces.createWorkspace(
      'PROJ1',
      'Project One',
      ['https://github.com/difflab-io/proj1'],
      personalActor,
    )
    await db.workspaces.createWorkspace('PROJ2', 'Project Two', [], personalActor)

    // Act
    const transferred = await db.workspaces.transferWorkspace({
      workspaceKey: 'PROJ1',
      sourceOrganizationId: personal.organization.id,
      targetOrganizationId: teamOrg.organization.id,
    })

    // Assert
    expect(transferred.organizationId).toBe(teamOrg.organization.id)
    expect(transferred.gitRemotes).toHaveLength(1)
    expect(transferred.gitRemotes[0]?.organizationId).toBe(teamOrg.organization.id)
    const remainingPersonal = await db.workspaces.listWorkspaces(personalActor)
    expect(remainingPersonal.map((w) => w.key)).toEqual(['PROJ2'])
  })

  it('when attempting to transfer a team org workspace into a personal account, then it throws WorkspaceTransferForbiddenError', async () => {
    // Arrange
    const db = await openMigratedDb('postgres')
    const alice = await db.users.createUser({ email: 'alice@example.com', displayName: 'Alice' })
    const personal = await db.organizations.createPersonalAccount({
      userId: alice.id,
      handle: 'alice',
    })
    const teamOrg = await db.organizations.createOrganization({
      slug: 'cloudvoyant',
      name: 'Cloudvoyant',
      ownerUserId: alice.id,
    })
    await db.workspaces.createWorkspace('DIFF', 'Difflab', [], {
      organizationId: teamOrg.organization.id,
      userId: alice.id,
    })

    // Act / Assert
    await expect(
      db.workspaces.transferWorkspace({
        workspaceKey: 'DIFF',
        sourceOrganizationId: teamOrg.organization.id,
        targetOrganizationId: personal.organization.id,
      }),
    ).rejects.toBeInstanceOf(WorkspaceTransferForbiddenError)
  })

  it('when upserting artifacts in org A and filtering by createdByUserId, then org B sees zero rows and author filter returns only matching user', async () => {
    // Arrange
    const db = await openMigratedDb('postgres')
    const alice = await db.users.createUser({ email: 'alice@example.com', displayName: 'Alice' })
    const bob = await db.users.createUser({ email: 'bob@example.com', displayName: 'Bob' })
    const orgA = await db.organizations.createOrganization({
      slug: 'org-alpha',
      name: 'Org Alpha',
      ownerUserId: alice.id,
    })
    const orgB = await db.organizations.createOrganization({
      slug: 'org-beta',
      name: 'Org Beta',
      ownerUserId: bob.id,
    })
    const wsA = await db.workspaces.createWorkspace('DIFF', 'Difflab', [], {
      organizationId: orgA.organization.id,
      userId: alice.id,
    })
    const hash = 'a'.repeat(64)
    await db.artifacts.upsertArtifact({
      organizationId: orgA.organization.id,
      workspaceId: wsA.id,
      workspaceKey: 'DIFF',
      repoSlug: 'github.com--difflab-io--difflab',
      kind: 'plan',
      slug: '261205-alice-plan',
      title: 'Alice Plan',
      status: 'in progress',
      createdByUserId: alice.id,
      updatedByUserId: alice.id,
      files: [
        {
          relativePath: 'PLAN.md',
          sha256: hash,
          sizeBytes: 120,
          updatedAt: new Date().toISOString(),
        },
      ],
    })
    await db.artifacts.upsertArtifact({
      organizationId: orgA.organization.id,
      workspaceId: wsA.id,
      workspaceKey: 'DIFF',
      repoSlug: 'github.com--difflab-io--difflab',
      kind: 'plan',
      slug: '261205-bob-plan',
      title: 'Bob Plan',
      status: 'draft',
      createdByUserId: bob.id,
      updatedByUserId: bob.id,
      files: [
        {
          relativePath: 'PLAN.md',
          sha256: hash,
          sizeBytes: 80,
          updatedAt: new Date().toISOString(),
        },
      ],
    })

    // Act
    const orgBList = await db.artifacts.listArtifacts({
      organizationId: orgB.organization.id,
      workspaceKey: 'DIFF',
    })
    const aliceOnly = await db.artifacts.listArtifacts({
      organizationId: orgA.organization.id,
      workspaceKey: 'DIFF',
      kind: 'plan',
      createdByUserId: alice.id,
    })

    // Assert
    expect(orgBList).toEqual([])
    expect(aliceOnly).toHaveLength(1)
    expect(aliceOnly[0]?.slug).toBe('261205-alice-plan')
  })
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
