import { sql } from 'kysely'
import { defineCloudMigration } from '../src/migrations.js'

// Constants -------------------------------------------------------------------
const ISOLATED_SANDBOX_TABLES = [
  'execution_runners',
  'execution_sandboxes',
  'execution_jobs',
] as const

// API -------------------------------------------------------------------------
/**
 * Add isolated ConnectRPC sandbox service tables (`execution_runners`, `execution_sandboxes`, `execution_jobs`)
 * with idempotency/dedupe constraints and RLS.
 */
export const migration0022SandboxConnectrpc = defineCloudMigration({
  name: '0022_sandbox_connectrpc',
  async up(db) {
    await db.schema
      .createTable('execution_runners')
      .addColumn('id', 'text', (col) => col.primaryKey())
      .addColumn('organization_id', 'text', (col) => col.notNull())
      .addColumn('user_id', 'text')
      .addColumn('sandbox_id', 'text')
      .addColumn('runner_key', 'text', (col) => col.notNull())
      .addColumn('display_name', 'text', (col) => col.notNull())
      .addColumn('environment', 'text', (col) => col.notNull())
      .addColumn('runtime_kind', 'text', (col) => col.notNull())
      .addColumn('mux_backend', 'text', (col) => col.notNull().defaultTo('none'))
      .addColumn('max_concurrency', 'integer', (col) => col.notNull().defaultTo(2))
      .addColumn('active_jobs', 'integer', (col) => col.notNull().defaultTo(0))
      .addColumn('status', 'text', (col) => col.notNull().defaultTo('online'))
      .addColumn('last_heartbeat_at', 'text', (col) => col.notNull())
      .addColumn('presence_expires_at', 'text', (col) => col.notNull())
      .addColumn('created_at', 'text', (col) => col.notNull())
      .addColumn('updated_at', 'text', (col) => col.notNull())
      .execute()

    await sql`
      CREATE UNIQUE INDEX execution_runners_org_env_key_idx
      ON execution_runners (organization_id, environment, runner_key)
    `.execute(db)

    await sql`
      CREATE INDEX execution_runners_org_user_status_idx
      ON execution_runners (organization_id, environment, user_id, status, presence_expires_at)
    `.execute(db)

    await db.schema
      .createTable('execution_sandboxes')
      .addColumn('id', 'text', (col) => col.primaryKey())
      .addColumn('organization_id', 'text', (col) => col.notNull())
      .addColumn('workspace_id', 'text')
      .addColumn('environment', 'text', (col) => col.notNull().defaultTo('remote'))
      .addColumn('runtime_kind', 'text', (col) => col.notNull())
      .addColumn('external_ref', 'text', (col) => col.notNull())
      .addColumn('runtime_class', 'text', (col) => col.notNull().defaultTo('default'))
      .addColumn('image', 'text')
      .addColumn('status', 'text', (col) => col.notNull().defaultTo('provisioning'))
      .addColumn('last_active_at', 'text')
      .addColumn('created_at', 'text', (col) => col.notNull())
      .addColumn('updated_at', 'text', (col) => col.notNull())
      .execute()

    await sql`
      CREATE INDEX execution_sandboxes_org_status_idx
      ON execution_sandboxes (organization_id, status, updated_at)
    `.execute(db)

    await db.schema
      .createTable('execution_jobs')
      .addColumn('id', 'text', (col) => col.primaryKey())
      .addColumn('organization_id', 'text', (col) => col.notNull())
      .addColumn('workspace_id', 'text')
      .addColumn('workspace_key', 'text', (col) => col.notNull())
      .addColumn('flow_run_id', 'text', (col) => col.notNull())
      .addColumn('parent_flow_run_id', 'text')
      .addColumn('target_user_id', 'text')
      .addColumn('requested_by_user_id', 'text')
      .addColumn('idempotency_key', 'text', (col) => col.notNull())
      .addColumn('dedupe_key', 'text')
      .addColumn('job_kind', 'text', (col) => col.notNull().defaultTo('sandbox_flow'))
      .addColumn('flow_name', 'text', (col) => col.notNull())
      .addColumn('prompt', 'text')
      .addColumn('command', 'text')
      .addColumn('repo_url', 'text')
      .addColumn('repo_slug', 'text')
      .addColumn('branch_name', 'text')
      .addColumn('source_kind', 'text', (col) => col.notNull().defaultTo('web'))
      .addColumn('external_ref', 'text')
      .addColumn('target_environment', 'text', (col) => col.notNull().defaultTo('auto'))
      .addColumn('assigned_environment', 'text')
      .addColumn('runtime_kind', 'text')
      .addColumn('runner_id', 'text')
      .addColumn('sandbox_id', 'text')
      .addColumn('sandbox_external_ref', 'text')
      .addColumn('status', 'text', (col) => col.notNull().defaultTo('queued'))
      .addColumn('current_phase', 'text')
      .addColumn('lease_token', 'text')
      .addColumn('lease_expires_at', 'text')
      .addColumn('attempt_count', 'integer', (col) => col.notNull().defaultTo(0))
      .addColumn('max_attempts', 'integer', (col) => col.notNull().defaultTo(3))
      .addColumn('sync_token', 'text')
      .addColumn('callback_url', 'text')
      .addColumn('callback_status', 'text', (col) => col.notNull().defaultTo('pending'))
      .addColumn('callback_attempts', 'integer', (col) => col.notNull().defaultTo(0))
      .addColumn('callback_last_error', 'text')
      .addColumn('exit_code', 'integer')
      .addColumn('error_message', 'text')
      .addColumn('log_tail', 'text')
      .addColumn('usage_json', 'text')
      .addColumn('metadata_json', 'text')
      .addColumn('request_id', 'text')
      .addColumn('image', 'text')
      .addColumn('local_grace_until', 'text')
      .addColumn('created_at', 'text', (col) => col.notNull())
      .addColumn('started_at', 'text')
      .addColumn('completed_at', 'text')
      .addColumn('updated_at', 'text', (col) => col.notNull())
      .execute()

    await sql`
      CREATE UNIQUE INDEX execution_jobs_org_idempotency_idx
      ON execution_jobs (organization_id, idempotency_key)
    `.execute(db)

    await sql`
      CREATE UNIQUE INDEX execution_jobs_org_active_dedupe_idx
      ON execution_jobs (organization_id, dedupe_key)
      WHERE dedupe_key IS NOT NULL AND status IN ('queued', 'leased', 'running')
    `.execute(db)

    await sql`
      CREATE INDEX execution_jobs_claim_idx
      ON execution_jobs (organization_id, status, target_environment, target_user_id, created_at)
    `.execute(db)

    await sql`
      CREATE INDEX execution_jobs_lease_idx
      ON execution_jobs (status, lease_expires_at)
    `.execute(db)

    for (const table of ISOLATED_SANDBOX_TABLES) {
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
    for (const table of [...ISOLATED_SANDBOX_TABLES].reverse()) {
      await sql.raw(`DROP POLICY IF EXISTS org_isolation_${table} ON ${table}`).execute(db)
      await sql.raw(`ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY`).execute(db)
    }

    await db.schema.dropTable('execution_jobs').ifExists().execute()
    await db.schema.dropTable('execution_sandboxes').ifExists().execute()
    await db.schema.dropTable('execution_runners').ifExists().execute()
  },
})
