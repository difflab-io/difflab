import { sql } from 'kysely'
import { defineSharedMigration } from '../src/migrations.js'

// API -------------------------------------------------------------------------
/** Create shared `flow_runs` table on both SQLite (local outbox) and PostgreSQL (cloud). */
export const migration0011FlowRuns = defineSharedMigration({
  name: '0011_flow_runs',
  async up(db) {
    await db.schema
      .createTable('flow_runs')
      .addColumn('id', 'text', (col) => col.primaryKey())
      .addColumn('organization_id', 'text', (col) => col.notNull())
      .addColumn('workspace_id', 'text')
      .addColumn('workspace_key', 'text')
      .addColumn('git_remote_id', 'text')
      .addColumn('repo_slug', 'text')
      .addColumn('executor_type', 'text', (col) => col.notNull().defaultTo('human'))
      .addColumn('executor_id', 'text', (col) => col.notNull())
      .addColumn('attributed_user_id', 'text')
      .addColumn('external_author_ref', 'text')
      .addColumn('human_contribution', 'text')
      .addColumn('attribution_json', 'text')
      .addColumn('parent_flow_run_id', 'text')
      .addColumn('flow_name', 'text', (col) => col.notNull())
      .addColumn('flow_rev', 'text')
      .addColumn('status', 'text', (col) => col.notNull().defaultTo('running'))
      .addColumn('execution_environment', 'text', (col) => col.notNull().defaultTo('local'))
      .addColumn('trigger_source', 'text', (col) => col.notNull().defaultTo('cli'))
      .addColumn('branch_name', 'text')
      .addColumn('external_pr_ref', 'text')
      .addColumn('external_issue_ref', 'text')
      .addColumn('duration_ms', 'integer')
      .addColumn('tokens_input', 'integer')
      .addColumn('tokens_output', 'integer')
      .addColumn('tokens_cached', 'integer')
      .addColumn('cost_usd_micros', 'integer')
      .addColumn('metrics_json', 'text')
      .addColumn('started_at', 'text', (col) => col.notNull())
      .addColumn('ended_at', 'text')
      .addColumn('synced_at', 'text')
      .execute()

    await sql`
      CREATE INDEX flow_runs_org_started_idx
      ON flow_runs (organization_id, started_at)
    `.execute(db)

    await sql`
      CREATE INDEX flow_runs_org_flow_started_idx
      ON flow_runs (organization_id, flow_name, started_at)
    `.execute(db)

    await sql`
      CREATE INDEX flow_runs_unsynced_idx
      ON flow_runs (workspace_key, repo_slug, synced_at)
    `.execute(db)
  },
  async down(db) {
    await db.schema.dropTable('flow_runs').ifExists().execute()
  },
})
