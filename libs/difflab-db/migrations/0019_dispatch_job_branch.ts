import { defineSharedMigration } from '../src/migrations.js'

// API -------------------------------------------------------------------------
/** Add nullable `branch_name` column to `flow_dispatch_jobs` for target branch checkout and same-branch queueing. */
export const migration0019DispatchJobBranch = defineSharedMigration({
  name: '0019_dispatch_job_branch',
  async up(db) {
    await db.schema.alterTable('flow_dispatch_jobs').addColumn('branch_name', 'text').execute()
  },
  async down(db) {
    await db.schema.alterTable('flow_dispatch_jobs').dropColumn('branch_name').execute()
  },
})
