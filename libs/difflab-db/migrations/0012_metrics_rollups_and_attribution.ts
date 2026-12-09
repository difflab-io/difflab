import { sql } from 'kysely'
import { defineCloudMigration } from '../src/migrations.js'

// API -------------------------------------------------------------------------
/** Create cloud-only `metrics_rollups`, `bot_principals`, `user_external_identities`, and RLS policies. */
export const migration0012MetricsRollupsAndAttribution = defineCloudMigration({
  name: '0012_metrics_rollups_and_attribution',
  async up(db) {
    await db.schema
      .createTable('bot_principals')
      .addColumn('id', 'text', (col) => col.primaryKey())
      .addColumn('organization_id', 'text', (col) =>
        col.notNull().references('organizations.id').onDelete('cascade'),
      )
      .addColumn('team_id', 'text', (col) => col.references('teams.id').onDelete('set null'))
      .addColumn('slug', 'text', (col) => col.notNull())
      .addColumn('display_name', 'text', (col) => col.notNull())
      .addColumn('kind', 'text', (col) => col.notNull().defaultTo('system_bot'))
      .addColumn('status', 'text', (col) => col.notNull().defaultTo('active'))
      .addColumn('created_at', 'text', (col) => col.notNull())
      .execute()

    await sql`
      CREATE UNIQUE INDEX bot_principals_org_slug_idx
      ON bot_principals (organization_id, slug)
    `.execute(db)

    await db.schema
      .createTable('user_external_identities')
      .addColumn('id', 'text', (col) => col.primaryKey())
      .addColumn('user_id', 'text', (col) =>
        col.notNull().references('users.id').onDelete('cascade'),
      )
      .addColumn('provider', 'text', (col) => col.notNull())
      .addColumn('external_user_id', 'text', (col) => col.notNull())
      .addColumn('external_handle', 'text', (col) => col.notNull())
      .addColumn('verified_email', 'text')
      .addColumn('linked_at', 'text', (col) => col.notNull())
      .execute()

    await sql`
      CREATE UNIQUE INDEX user_external_identities_provider_ext_idx
      ON user_external_identities (provider, external_user_id)
    `.execute(db)

    await sql`
      CREATE INDEX user_external_identities_user_idx
      ON user_external_identities (user_id)
    `.execute(db)

    await db.schema
      .createTable('metrics_rollups')
      .addColumn('id', 'text', (col) => col.primaryKey())
      .addColumn('organization_id', 'text', (col) =>
        col.notNull().references('organizations.id').onDelete('cascade'),
      )
      .addColumn('workspace_id', 'text', (col) =>
        col.references('workspaces.id').onDelete('cascade'),
      )
      .addColumn('git_remote_id', 'text', (col) =>
        col.references('git_remotes.id').onDelete('cascade'),
      )
      .addColumn('user_id', 'text', (col) => col.references('users.id').onDelete('set null'))
      .addColumn('executor_type', 'text', (col) => col.notNull().defaultTo('all'))
      .addColumn('flow_name', 'text')
      .addColumn('granularity', 'text', (col) => col.notNull())
      .addColumn('bucket_start', 'text', (col) => col.notNull())
      .addColumn('scope_key', 'text', (col) => col.notNull())
      .addColumn('counters_json', 'text', (col) => col.notNull())
      .addColumn('updated_at', 'text', (col) => col.notNull())
      .execute()

    await sql`
      CREATE UNIQUE INDEX metrics_rollups_scope_bucket_idx
      ON metrics_rollups (organization_id, scope_key, granularity, bucket_start)
    `.execute(db)

    await sql`
      CREATE INDEX metrics_rollups_org_granularity_bucket_idx
      ON metrics_rollups (organization_id, granularity, bucket_start)
    `.execute(db)

    // Provision a default system `difflab-io` bot principal for existing organizations.
    await sql`
      INSERT INTO bot_principals (id, organization_id, team_id, slug, display_name, kind, status, created_at)
      SELECT
        'bot_' || o.id,
        o.id,
        NULL,
        'difflab-io',
        'Difflab Bot',
        'system_bot',
        'active',
        o.created_at
      FROM organizations o
      ON CONFLICT (organization_id, slug) DO NOTHING
    `.execute(db)

    for (const table of ['flow_runs', 'metrics_rollups', 'bot_principals']) {
      await sql.raw(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`).execute(db)
      await sql
        .raw(
          `CREATE POLICY org_isolation_${table} ON ${table}
           USING (organization_id = current_setting('difflab.organization_id', true))
           WITH CHECK (organization_id = current_setting('difflab.organization_id', true))`,
        )
        .execute(db)
    }
  },
  async down(db) {
    for (const table of ['bot_principals', 'metrics_rollups', 'flow_runs']) {
      await sql.raw(`DROP POLICY IF EXISTS org_isolation_${table} ON ${table}`).execute(db)
      await sql.raw(`ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY`).execute(db)
    }
    await db.schema.dropTable('metrics_rollups').ifExists().execute()
    await db.schema.dropTable('user_external_identities').ifExists().execute()
    await db.schema.dropTable('bot_principals').ifExists().execute()
  },
})
