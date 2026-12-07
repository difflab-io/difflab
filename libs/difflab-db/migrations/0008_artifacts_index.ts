import { sql } from 'kysely'
import { defineCloudMigration } from '../src/migrations.js'

// API -------------------------------------------------------------------------
/** Create cloud-only `artifacts` metadata index table with tenant RLS and author index. */
export const migration0008ArtifactsIndex = defineCloudMigration({
  name: '0008_artifacts_index',
  async up(db) {
    await db.schema
      .createTable('artifacts')
      .addColumn('id', 'text', (col) => col.primaryKey())
      .addColumn('organization_id', 'text', (col) => col.notNull())
      .addColumn('workspace_id', 'text', (col) =>
        col.notNull().references('workspaces.id').onDelete('cascade'),
      )
      .addColumn('workspace_key', 'text', (col) => col.notNull())
      .addColumn('repo_slug', 'text', (col) => col.notNull())
      .addColumn('kind', 'text', (col) => col.notNull())
      .addColumn('slug', 'text', (col) => col.notNull())
      .addColumn('title', 'text', (col) => col.notNull())
      .addColumn('status', 'text')
      .addColumn('created_by_user_id', 'text', (col) => col.notNull())
      .addColumn('updated_by_user_id', 'text')
      .addColumn('manifest_json', 'text', (col) => col.notNull().defaultTo('[]'))
      .addColumn('created_at', 'text', (col) => col.notNull())
      .addColumn('updated_at', 'text', (col) => col.notNull())
      .execute()

    await sql`
      CREATE UNIQUE INDEX artifacts_owner_unique_idx
      ON artifacts (organization_id, workspace_key, repo_slug, created_by_user_id, kind, slug)
    `.execute(db)

    await sql`
      CREATE INDEX artifacts_author_idx
      ON artifacts (organization_id, workspace_key, kind, created_by_user_id)
    `.execute(db)

    await sql`ALTER TABLE artifacts ENABLE ROW LEVEL SECURITY`.execute(db)

    await sql`
      CREATE POLICY org_isolation_artifacts ON artifacts
      USING (
        organization_id = current_setting('difflab.organization_id', true)
        OR EXISTS (
          SELECT 1 FROM workspaces w
          WHERE w.id = artifacts.workspace_id AND w.visibility = 'public'
        )
      )
      WITH CHECK (organization_id = current_setting('difflab.organization_id', true))
    `.execute(db)
  },
  async down(db) {
    await sql`DROP POLICY IF EXISTS org_isolation_artifacts ON artifacts`.execute(db)
    await sql`ALTER TABLE artifacts DISABLE ROW LEVEL SECURITY`.execute(db)
    await sql`DROP INDEX IF EXISTS artifacts_author_idx`.execute(db)
    await sql`DROP INDEX IF EXISTS artifacts_owner_unique_idx`.execute(db)
    await db.schema.dropTable('artifacts').ifExists().execute()
  },
})
