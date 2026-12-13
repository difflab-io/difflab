import { sql } from 'kysely'
import { defineSharedMigration } from '../src/migrations.js'

// API -------------------------------------------------------------------------
/** Create shared runner, dispatch queue, policy, and webhook tables on both SQLite and PostgreSQL. */
export const migration0017SandboxRunnersAndDispatchQueue = defineSharedMigration({
  name: '0017_sandbox_runners_and_dispatch_queue',
  async up(db) {
    await db.schema
      .createTable('sandbox_runners')
      .addColumn('id', 'text', (col) => col.primaryKey())
      .addColumn('organization_id', 'text', (col) => col.notNull())
      .addColumn('user_id', 'text')
      .addColumn('sandbox_id', 'text')
      .addColumn('environment', 'text', (col) => col.notNull())
      .addColumn('runner_key', 'text', (col) => col.notNull())
      .addColumn('display_name', 'text', (col) => col.notNull())
      .addColumn('mux_backend', 'text', (col) => col.notNull().defaultTo('herdr'))
      .addColumn('mux_session', 'text', (col) => col.notNull().defaultTo('difflab-flows'))
      .addColumn('default_harness', 'text')
      .addColumn('max_concurrency', 'integer', (col) => col.notNull().defaultTo(2))
      .addColumn('active_jobs', 'integer', (col) => col.notNull().defaultTo(0))
      .addColumn('workstation_config_sha256', 'text')
      .addColumn('status', 'text', (col) => col.notNull().defaultTo('online'))
      .addColumn('last_heartbeat_at', 'text', (col) => col.notNull())
      .addColumn('lease_expires_at', 'text', (col) => col.notNull())
      .addColumn('created_at', 'text', (col) => col.notNull())
      .addColumn('updated_at', 'text', (col) => col.notNull())
      .execute()

    await sql`
      CREATE UNIQUE INDEX sandbox_runners_org_env_key_idx
      ON sandbox_runners (organization_id, environment, runner_key)
    `.execute(db)

    await sql`
      CREATE INDEX sandbox_runners_org_status_lease_idx
      ON sandbox_runners (organization_id, environment, status, lease_expires_at)
    `.execute(db)

    await db.schema
      .createTable('flow_dispatch_jobs')
      .addColumn('id', 'text', (col) => col.primaryKey())
      .addColumn('organization_id', 'text', (col) => col.notNull())
      .addColumn('workspace_id', 'text')
      .addColumn('workspace_key', 'text', (col) => col.notNull())
      .addColumn('target_user_id', 'text', (col) => col.notNull())
      .addColumn('requested_by_user_id', 'text', (col) => col.notNull())
      .addColumn('flow_run_id', 'text', (col) => col.notNull())
      .addColumn('parent_flow_run_id', 'text')
      .addColumn('executor_type', 'text', (col) => col.notNull().defaultTo('bot'))
      .addColumn('executor_id', 'text', (col) => col.notNull().defaultTo('bot_local'))
      .addColumn('attributed_user_id', 'text')
      .addColumn('external_author_ref', 'text')
      .addColumn('repo_url', 'text')
      .addColumn('repo_slug', 'text')
      .addColumn('flow_name', 'text', (col) => col.notNull())
      .addColumn('prompt', 'text')
      .addColumn('command', 'text')
      .addColumn('source_kind', 'text', (col) => col.notNull().defaultTo('cli'))
      .addColumn('external_ref', 'text')
      .addColumn('execution_target', 'text', (col) => col.notNull().defaultTo('auto'))
      .addColumn('assigned_target', 'text', (col) => col.notNull())
      .addColumn('target_sandbox_id', 'text')
      .addColumn('workstation_config_sha256', 'text')
      .addColumn('runner_id', 'text')
      .addColumn('sandbox_session_id', 'text')
      .addColumn('mux_backend', 'text')
      .addColumn('mux_session', 'text')
      .addColumn('mux_window', 'text')
      .addColumn('harness_kind', 'text')
      .addColumn('conversation_id', 'text')
      .addColumn('status', 'text', (col) => col.notNull().defaultTo('queued'))
      .addColumn('lease_token', 'text')
      .addColumn('lease_expires_at', 'text')
      .addColumn('attempt_count', 'integer', (col) => col.notNull().defaultTo(0))
      .addColumn('max_attempts', 'integer', (col) => col.notNull().defaultTo(3))
      .addColumn('error_message', 'text')
      .addColumn('result_flow_path', 'text')
      .addColumn('created_at', 'text', (col) => col.notNull())
      .addColumn('started_at', 'text')
      .addColumn('completed_at', 'text')
      .addColumn('updated_at', 'text', (col) => col.notNull())
      .execute()

    await sql`
      CREATE INDEX flow_dispatch_jobs_claim_idx
      ON flow_dispatch_jobs (organization_id, assigned_target, status, created_at)
    `.execute(db)

    await sql`
      CREATE INDEX flow_dispatch_jobs_lease_idx
      ON flow_dispatch_jobs (status, lease_expires_at)
    `.execute(db)

    await sql`
      CREATE INDEX flow_dispatch_jobs_runner_idx
      ON flow_dispatch_jobs (runner_id, status)
    `.execute(db)

    await db.schema
      .createTable('sandbox_policies')
      .addColumn('organization_id', 'text', (col) => col.primaryKey())
      .addColumn('mise_toml', 'text', (col) => col.notNull().defaultTo(''))
      .addColumn('fnox_toml', 'text')
      .addColumn('harness_config_json', 'text')
      .addColumn('presence_lease_ms', 'integer', (col) => col.notNull().defaultTo(60000))
      .addColumn('local_job_lease_ms', 'integer', (col) => col.notNull().defaultTo(300000))
      .addColumn('remote_job_lease_ms', 'integer', (col) => col.notNull().defaultTo(120000))
      .addColumn('local_interruption_policy', 'text', (col) =>
        col.notNull().defaultTo('mark-interrupted'),
      )
      .addColumn('sha256', 'text', (col) => col.notNull())
      .addColumn('updated_by_user_id', 'text')
      .addColumn('created_at', 'text', (col) => col.notNull())
      .addColumn('updated_at', 'text', (col) => col.notNull())
      .execute()

    await db.schema
      .createTable('webhook_integrations')
      .addColumn('id', 'text', (col) => col.primaryKey())
      .addColumn('organization_id', 'text', (col) => col.notNull())
      .addColumn('workspace_id', 'text')
      .addColumn('provider', 'text', (col) => col.notNull())
      .addColumn('mode', 'text', (col) => col.notNull().defaultTo('manual_webhook'))
      .addColumn('external_account_id', 'text')
      .addColumn('secret_ciphertext', 'text')
      .addColumn('verified_at', 'text')
      .addColumn('last_delivery_at', 'text')
      .addColumn('last_event_type', 'text')
      .addColumn('status', 'text', (col) => col.notNull().defaultTo('pending'))
      .addColumn('created_at', 'text', (col) => col.notNull())
      .addColumn('updated_at', 'text', (col) => col.notNull())
      .execute()

    await sql`
      CREATE INDEX webhook_integrations_org_provider_idx
      ON webhook_integrations (organization_id, provider, status)
    `.execute(db)

    await db.schema
      .createTable('webhook_trigger_rules')
      .addColumn('id', 'text', (col) => col.primaryKey())
      .addColumn('integration_id', 'text', (col) =>
        col.notNull().references('webhook_integrations.id').onDelete('cascade'),
      )
      .addColumn('organization_id', 'text', (col) => col.notNull())
      .addColumn('workspace_id', 'text')
      .addColumn('workspace_key', 'text', (col) => col.notNull())
      .addColumn('event_type', 'text', (col) => col.notNull())
      .addColumn('filter_json', 'text')
      .addColumn('flow_name', 'text', (col) => col.notNull())
      .addColumn('execution_target', 'text', (col) => col.notNull().defaultTo('auto'))
      .addColumn('target_user_id', 'text')
      .addColumn('enabled', 'integer', (col) => col.notNull().defaultTo(1))
      .addColumn('created_at', 'text', (col) => col.notNull())
      .addColumn('updated_at', 'text', (col) => col.notNull())
      .execute()

    await sql`
      CREATE INDEX webhook_trigger_rules_integration_event_idx
      ON webhook_trigger_rules (integration_id, event_type, enabled)
    `.execute(db)

    await db.schema
      .createTable('webhook_deliveries')
      .addColumn('id', 'text', (col) => col.primaryKey())
      .addColumn('organization_id', 'text', (col) => col.notNull())
      .addColumn('integration_id', 'text', (col) =>
        col.notNull().references('webhook_integrations.id').onDelete('cascade'),
      )
      .addColumn('provider', 'text', (col) => col.notNull())
      .addColumn('delivery_key', 'text', (col) => col.notNull())
      .addColumn('event_type', 'text', (col) => col.notNull())
      .addColumn('external_ref', 'text')
      .addColumn('status', 'text', (col) => col.notNull().defaultTo('received'))
      .addColumn('dispatch_job_id', 'text')
      .addColumn('error_message', 'text')
      .addColumn('received_at', 'text', (col) => col.notNull())
      .execute()

    await sql`
      CREATE UNIQUE INDEX webhook_deliveries_dedupe_idx
      ON webhook_deliveries (provider, integration_id, delivery_key)
    `.execute(db)

    await sql`
      CREATE INDEX webhook_deliveries_integration_received_idx
      ON webhook_deliveries (integration_id, received_at)
    `.execute(db)
  },
  async down(db) {
    await db.schema.dropTable('webhook_deliveries').ifExists().execute()
    await db.schema.dropTable('webhook_trigger_rules').ifExists().execute()
    await db.schema.dropTable('webhook_integrations').ifExists().execute()
    await db.schema.dropTable('sandbox_policies').ifExists().execute()
    await db.schema.dropTable('flow_dispatch_jobs').ifExists().execute()
    await db.schema.dropTable('sandbox_runners').ifExists().execute()
  },
})
