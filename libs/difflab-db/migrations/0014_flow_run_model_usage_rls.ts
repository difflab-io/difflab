import { sql } from 'kysely'
import { defineCloudMigration } from '../src/migrations.js'

// API -------------------------------------------------------------------------
/** Enable PostgreSQL row-level security isolation on `flow_run_model_usage`. */
export const migration0014FlowRunModelUsageRls = defineCloudMigration({
  name: '0014_flow_run_model_usage_rls',
  async up(db) {
    await sql`ALTER TABLE flow_run_model_usage ENABLE ROW LEVEL SECURITY`.execute(db)
    await sql`
      CREATE POLICY org_isolation_flow_run_model_usage ON flow_run_model_usage
      USING (organization_id = current_setting('difflab.organization_id', true))
      WITH CHECK (organization_id = current_setting('difflab.organization_id', true))
    `.execute(db)
  },
  async down(db) {
    await sql`DROP POLICY IF EXISTS org_isolation_flow_run_model_usage ON flow_run_model_usage`.execute(
      db,
    )
    await sql`ALTER TABLE flow_run_model_usage DISABLE ROW LEVEL SECURITY`.execute(db)
  },
})
