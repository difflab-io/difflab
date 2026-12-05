import { sql } from 'kysely'
import { defineCloudMigration } from '../src/migrations.js'

// API -------------------------------------------------------------------------
export const migration0003OrgsAndTeams = defineCloudMigration({
  name: '0003_orgs_and_teams',
  async up(db) {
    await sql`DROP POLICY IF EXISTS workspace_isolation_members ON workspace_members`.execute(db)
    await sql`DROP POLICY IF EXISTS workspace_isolation_git_remotes ON git_remotes`.execute(db)
    await sql`DROP POLICY IF EXISTS workspace_isolation_projects ON projects`.execute(db)
    await sql`ALTER TABLE projects DISABLE ROW LEVEL SECURITY`.execute(db)
    await sql`ALTER TABLE git_remotes DISABLE ROW LEVEL SECURITY`.execute(db)
    await sql`ALTER TABLE workspace_members DISABLE ROW LEVEL SECURITY`.execute(db)

    await db.schema.alterTable('workspaces').renameTo('organizations').execute()
    await db.schema.alterTable('workspace_members').renameTo('organization_members').execute()
    await db.schema
      .alterTable('organization_members')
      .renameColumn('workspace_id', 'organization_id')
      .execute()

    await db.schema
      .createTable('teams')
      .addColumn('id', 'text', (col) => col.primaryKey())
      .addColumn('organization_id', 'text', (col) =>
        col.notNull().references('organizations.id').onDelete('cascade'),
      )
      .addColumn('slug', 'text', (col) => col.notNull())
      .addColumn('name', 'text', (col) => col.notNull())
      .addColumn('is_default', 'boolean', (col) => col.notNull().defaultTo(false))
      .addColumn('created_at', 'text', (col) => col.notNull())
      .execute()

    await db.schema
      .createIndex('teams_org_slug_unique')
      .on('teams')
      .columns(['organization_id', 'slug'])
      .unique()
      .execute()

    await sql`
      CREATE UNIQUE INDEX teams_org_default_unique
      ON teams (organization_id)
      WHERE is_default = true
    `.execute(db)

    await db.schema
      .createTable('team_members')
      .addColumn('team_id', 'text', (col) =>
        col.notNull().references('teams.id').onDelete('cascade'),
      )
      .addColumn('user_id', 'text', (col) =>
        col.notNull().references('users.id').onDelete('cascade'),
      )
      .addColumn('organization_id', 'text', (col) =>
        col.notNull().references('organizations.id').onDelete('cascade'),
      )
      .addColumn('role', 'text', (col) => col.notNull())
      .addColumn('created_at', 'text', (col) => col.notNull())
      .addPrimaryKeyConstraint('team_members_pk', ['team_id', 'user_id'])
      .execute()

    await sql`
      INSERT INTO teams (id, organization_id, slug, name, is_default, created_at)
      SELECT 'team-default-' || id, id, 'default', 'Default', true, created_at
      FROM organizations
    `.execute(db)

    await sql`
      INSERT INTO team_members (team_id, user_id, organization_id, role, created_at)
      SELECT 'team-default-' || organization_id, user_id, organization_id, 'member', created_at
      FROM organization_members
    `.execute(db)
  },
  async down(db) {
    await db.schema.dropTable('team_members').execute()
    await db.schema.dropTable('teams').execute()
    await db.schema
      .alterTable('organization_members')
      .renameColumn('organization_id', 'workspace_id')
      .execute()
    await db.schema.alterTable('organization_members').renameTo('workspace_members').execute()
    await db.schema.alterTable('organizations').renameTo('workspaces').execute()

    await sql`ALTER TABLE projects ENABLE ROW LEVEL SECURITY`.execute(db)
    await sql`ALTER TABLE git_remotes ENABLE ROW LEVEL SECURITY`.execute(db)
    await sql`ALTER TABLE workspace_members ENABLE ROW LEVEL SECURITY`.execute(db)

    await sql`
      CREATE POLICY workspace_isolation_projects ON projects
      USING (workspace_id = current_setting('difflab.workspace_id', true))
      WITH CHECK (workspace_id = current_setting('difflab.workspace_id', true))
    `.execute(db)

    await sql`
      CREATE POLICY workspace_isolation_git_remotes ON git_remotes
      USING (workspace_id = current_setting('difflab.workspace_id', true))
      WITH CHECK (workspace_id = current_setting('difflab.workspace_id', true))
    `.execute(db)

    await sql`
      CREATE POLICY workspace_isolation_members ON workspace_members
      USING (workspace_id = current_setting('difflab.workspace_id', true))
      WITH CHECK (workspace_id = current_setting('difflab.workspace_id', true))
    `.execute(db)
  },
})
