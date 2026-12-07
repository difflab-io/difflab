import { sql } from 'kysely'
import { defineCloudMigration } from '../src/migrations.js'

// API -------------------------------------------------------------------------
/** Create cloud-only sandbox workstation tables, RLS policies, and `users.preferred_mux_backend`. */
export const migration0010Sandboxes = defineCloudMigration({
  name: '0010_sandboxes',
  async up(db) {
    await db.schema
      .alterTable('users')
      .addColumn('preferred_mux_backend', 'text', (col) => col.notNull().defaultTo('herdr'))
      .execute()

    await db.schema
      .createTable('workstation_configs')
      .addColumn('id', 'text', (col) => col.primaryKey())
      .addColumn('organization_id', 'text', (col) =>
        col.notNull().references('organizations.id').onDelete('cascade'),
      )
      .addColumn('workspace_id', 'text', (col) =>
        col.references('workspaces.id').onDelete('cascade'),
      )
      .addColumn('mise_toml', 'text', (col) => col.notNull().defaultTo(''))
      .addColumn('fnox_toml', 'text')
      .addColumn('sha256', 'text', (col) => col.notNull())
      .addColumn('updated_by_user_id', 'text', (col) =>
        col.references('users.id').onDelete('set null'),
      )
      .addColumn('created_at', 'text', (col) => col.notNull())
      .addColumn('updated_at', 'text', (col) => col.notNull())
      .execute()

    await sql`
      CREATE UNIQUE INDEX workstation_configs_org_default_idx
      ON workstation_configs (organization_id)
      WHERE workspace_id IS NULL
    `.execute(db)

    await sql`
      CREATE UNIQUE INDEX workstation_configs_workspace_idx
      ON workstation_configs (organization_id, workspace_id)
      WHERE workspace_id IS NOT NULL
    `.execute(db)

    await db.schema
      .createTable('sandboxes')
      .addColumn('id', 'text', (col) => col.primaryKey())
      .addColumn('organization_id', 'text', (col) =>
        col.notNull().references('organizations.id').onDelete('cascade'),
      )
      .addColumn('user_id', 'text', (col) => col.references('users.id').onDelete('set null'))
      .addColumn('provider_kind', 'text', (col) => col.notNull())
      .addColumn('external_id', 'text', (col) => col.notNull())
      .addColumn('instance_name', 'text', (col) => col.notNull())
      .addColumn('status', 'text', (col) => col.notNull())
      .addColumn('ssh_host', 'text')
      .addColumn('ssh_port', 'integer', (col) => col.notNull().defaultTo(22))
      .addColumn('ssh_user', 'text', (col) => col.notNull().defaultTo('openbase'))
      .addColumn('host_public_key', 'text')
      .addColumn('mise_config_sha256', 'text')
      .addColumn('last_active_at', 'text')
      .addColumn('created_at', 'text', (col) => col.notNull())
      .addColumn('updated_at', 'text', (col) => col.notNull())
      .execute()

    await sql`
      CREATE UNIQUE INDEX sandboxes_org_active_idx
      ON sandboxes (organization_id)
      WHERE status <> 'terminated'
    `.execute(db)

    await db.schema
      .createTable('sandbox_sessions')
      .addColumn('id', 'text', (col) => col.primaryKey())
      .addColumn('sandbox_id', 'text', (col) =>
        col.notNull().references('sandboxes.id').onDelete('cascade'),
      )
      .addColumn('organization_id', 'text', (col) =>
        col.notNull().references('organizations.id').onDelete('cascade'),
      )
      .addColumn('workspace_id', 'text', (col) =>
        col.notNull().references('workspaces.id').onDelete('cascade'),
      )
      .addColumn('user_id', 'text', (col) =>
        col.notNull().references('users.id').onDelete('cascade'),
      )
      .addColumn('mux_backend', 'text', (col) => col.notNull())
      .addColumn('mux_session_name', 'text', (col) => col.notNull())
      .addColumn('flow_run_id', 'text')
      .addColumn('status', 'text', (col) => col.notNull())
      .addColumn('created_at', 'text', (col) => col.notNull())
      .addColumn('ended_at', 'text')
      .execute()

    await sql`
      CREATE INDEX sandbox_sessions_sandbox_status_idx
      ON sandbox_sessions (sandbox_id, status)
    `.execute(db)

    await db.schema
      .createTable('org_vault_secrets')
      .addColumn('id', 'text', (col) => col.primaryKey())
      .addColumn('organization_id', 'text', (col) =>
        col.notNull().references('organizations.id').onDelete('cascade'),
      )
      .addColumn('key', 'text', (col) => col.notNull())
      .addColumn('ciphertext', 'text', (col) => col.notNull())
      .addColumn('kms_key_ref', 'text')
      .addColumn('updated_by_user_id', 'text', (col) =>
        col.references('users.id').onDelete('set null'),
      )
      .addColumn('created_at', 'text', (col) => col.notNull())
      .addColumn('updated_at', 'text', (col) => col.notNull())
      .execute()

    await sql`
      CREATE UNIQUE INDEX org_vault_secrets_org_key_idx
      ON org_vault_secrets (organization_id, key)
    `.execute(db)

    for (const table of [
      'workstation_configs',
      'sandboxes',
      'sandbox_sessions',
      'org_vault_secrets',
    ]) {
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
    for (const table of [
      'org_vault_secrets',
      'sandbox_sessions',
      'sandboxes',
      'workstation_configs',
    ]) {
      await sql.raw(`DROP POLICY IF EXISTS org_isolation_${table} ON ${table}`).execute(db)
      await sql.raw(`ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY`).execute(db)
    }
    await db.schema.dropTable('org_vault_secrets').ifExists().execute()
    await db.schema.dropTable('sandbox_sessions').ifExists().execute()
    await db.schema.dropTable('sandboxes').ifExists().execute()
    await db.schema.dropTable('workstation_configs').ifExists().execute()
    await db.schema.alterTable('users').dropColumn('preferred_mux_backend').execute()
  },
})
