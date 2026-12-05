import { sql } from 'kysely'
import { defineCloudMigration } from '../src/migrations.js'

// API -------------------------------------------------------------------------
export const migration0005OrgRls = defineCloudMigration({
  name: '0005_org_rls',
  async up(db) {
    await sql`ALTER TABLE workspaces ENABLE ROW LEVEL SECURITY`.execute(db)
    await sql`ALTER TABLE git_remotes ENABLE ROW LEVEL SECURITY`.execute(db)
    await sql`ALTER TABLE organization_members ENABLE ROW LEVEL SECURITY`.execute(db)
    await sql`ALTER TABLE teams ENABLE ROW LEVEL SECURITY`.execute(db)
    await sql`ALTER TABLE team_members ENABLE ROW LEVEL SECURITY`.execute(db)

    await sql`
      CREATE POLICY org_isolation_workspaces ON workspaces
      USING (organization_id = current_setting('difflab.organization_id', true))
      WITH CHECK (organization_id = current_setting('difflab.organization_id', true))
    `.execute(db)

    await sql`
      CREATE POLICY org_isolation_git_remotes ON git_remotes
      USING (organization_id = current_setting('difflab.organization_id', true))
      WITH CHECK (organization_id = current_setting('difflab.organization_id', true))
    `.execute(db)

    await sql`
      CREATE POLICY org_isolation_org_members ON organization_members
      USING (organization_id = current_setting('difflab.organization_id', true))
      WITH CHECK (organization_id = current_setting('difflab.organization_id', true))
    `.execute(db)

    await sql`
      CREATE POLICY org_isolation_teams ON teams
      USING (organization_id = current_setting('difflab.organization_id', true))
      WITH CHECK (organization_id = current_setting('difflab.organization_id', true))
    `.execute(db)

    await sql`
      CREATE POLICY org_isolation_team_members ON team_members
      USING (organization_id = current_setting('difflab.organization_id', true))
      WITH CHECK (organization_id = current_setting('difflab.organization_id', true))
    `.execute(db)
  },
  async down(db) {
    await sql`DROP POLICY IF EXISTS org_isolation_team_members ON team_members`.execute(db)
    await sql`DROP POLICY IF EXISTS org_isolation_teams ON teams`.execute(db)
    await sql`DROP POLICY IF EXISTS org_isolation_org_members ON organization_members`.execute(db)
    await sql`DROP POLICY IF EXISTS org_isolation_git_remotes ON git_remotes`.execute(db)
    await sql`DROP POLICY IF EXISTS org_isolation_workspaces ON workspaces`.execute(db)
    await sql`ALTER TABLE team_members DISABLE ROW LEVEL SECURITY`.execute(db)
    await sql`ALTER TABLE teams DISABLE ROW LEVEL SECURITY`.execute(db)
    await sql`ALTER TABLE organization_members DISABLE ROW LEVEL SECURITY`.execute(db)
    await sql`ALTER TABLE git_remotes DISABLE ROW LEVEL SECURITY`.execute(db)
    await sql`ALTER TABLE workspaces DISABLE ROW LEVEL SECURITY`.execute(db)
  },
})
