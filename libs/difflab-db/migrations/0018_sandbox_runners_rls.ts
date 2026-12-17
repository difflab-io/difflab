import { sql } from 'kysely'
import { defineCloudMigration } from '../src/migrations.js'

// Constants -------------------------------------------------------------------
const RLS_TABLES = [
  'sandbox_runners',
  'flow_dispatch_jobs',
  'sandbox_policies',
  'webhook_integrations',
  'webhook_trigger_rules',
  'webhook_deliveries',
] as const

// API -------------------------------------------------------------------------
/** Enable PostgreSQL RLS across runner, dispatch, policy, and webhook tables and add remote harness/policy columns to `workstation_configs`. */
export const migration0018SandboxRunnersRls = defineCloudMigration({
  name: '0018_sandbox_runners_rls',
  async up(db) {
    await db.schema
      .alterTable('workstation_configs')
      .addColumn('harness_config_json', 'text')
      .addColumn('runner_policy_json', 'text')
      .execute()

    for (const table of RLS_TABLES) {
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
    for (const table of [...RLS_TABLES].reverse()) {
      await sql.raw(`DROP POLICY IF EXISTS org_isolation_${table} ON ${table}`).execute(db)
      await sql.raw(`ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY`).execute(db)
    }
    await db.schema
      .alterTable('workstation_configs')
      .dropColumn('runner_policy_json')
      .dropColumn('harness_config_json')
      .execute()
  },
})
