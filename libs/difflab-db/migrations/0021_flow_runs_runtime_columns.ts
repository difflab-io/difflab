import { defineSharedMigration } from '../src/migrations.js'

// API -------------------------------------------------------------------------
/** Add unified execution environment, runtime kind, current phase, failure log_tail, and dispatch_job_id columns to `flow_runs`. */
export const migration0021FlowRunsRuntimeColumns = defineSharedMigration({
  name: '0021_flow_runs_runtime_columns',
  async up(db) {
    await db.schema.alterTable('flow_runs').addColumn('environment', 'text').execute()
    await db.schema.alterTable('flow_runs').addColumn('runtime_kind', 'text').execute()
    await db.schema.alterTable('flow_runs').addColumn('current_phase', 'text').execute()
    await db.schema.alterTable('flow_runs').addColumn('log_tail', 'text').execute()
    await db.schema.alterTable('flow_runs').addColumn('dispatch_job_id', 'text').execute()
  },
  async down(db) {
    await db.schema.alterTable('flow_runs').dropColumn('dispatch_job_id').execute()
    await db.schema.alterTable('flow_runs').dropColumn('log_tail').execute()
    await db.schema.alterTable('flow_runs').dropColumn('current_phase').execute()
    await db.schema.alterTable('flow_runs').dropColumn('runtime_kind').execute()
    await db.schema.alterTable('flow_runs').dropColumn('environment').execute()
  },
})
