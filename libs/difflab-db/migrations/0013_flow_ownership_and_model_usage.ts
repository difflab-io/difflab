import { sql } from 'kysely'
import { defineSharedMigration } from '../src/migrations.js'

// API -------------------------------------------------------------------------
/** Add ownership (`owner_type`, `owner_user_id`, `owner_team_id`) to `flow_runs` and create `flow_run_model_usage`. */
export const migration0013FlowOwnershipAndModelUsage = defineSharedMigration({
  name: '0013_flow_ownership_and_model_usage',
  async up(db) {
    await db.schema
      .alterTable('flow_runs')
      .addColumn('owner_type', 'text', (col) => col.notNull().defaultTo('user'))
      .execute()
    await db.schema.alterTable('flow_runs').addColumn('owner_user_id', 'text').execute()
    await db.schema.alterTable('flow_runs').addColumn('owner_team_id', 'text').execute()

    await sql`
      UPDATE flow_runs
      SET
        owner_type = CASE WHEN attributed_user_id IS NULL THEN 'team' ELSE 'user' END,
        owner_user_id = attributed_user_id
    `.execute(db)

    await sql`
      CREATE INDEX flow_runs_org_owner_type_idx
      ON flow_runs (organization_id, owner_type, started_at)
    `.execute(db)

    await db.schema
      .createTable('flow_run_model_usage')
      .addColumn('id', 'text', (col) => col.primaryKey())
      .addColumn('flow_run_id', 'text', (col) =>
        col.notNull().references('flow_runs.id').onDelete('cascade'),
      )
      .addColumn('organization_id', 'text', (col) => col.notNull())
      .addColumn('harness', 'text')
      .addColumn('model', 'text', (col) => col.notNull())
      .addColumn('tokens_input', 'integer', (col) => col.notNull().defaultTo(0))
      .addColumn('tokens_output', 'integer', (col) => col.notNull().defaultTo(0))
      .addColumn('tokens_cached', 'integer', (col) => col.notNull().defaultTo(0))
      .addColumn('cost_usd_micros', 'integer', (col) => col.notNull().defaultTo(0))
      .addColumn('calls', 'integer', (col) => col.notNull().defaultTo(1))
      .execute()

    await sql`
      CREATE INDEX flow_run_model_usage_run_idx
      ON flow_run_model_usage (flow_run_id)
    `.execute(db)

    await sql`
      CREATE INDEX flow_run_model_usage_org_model_idx
      ON flow_run_model_usage (organization_id, model)
    `.execute(db)

    await sql`
      CREATE INDEX flow_run_model_usage_org_harness_idx
      ON flow_run_model_usage (organization_id, harness)
    `.execute(db)
  },
  async down(db) {
    await db.schema.dropTable('flow_run_model_usage').ifExists().execute()
    await sql`DROP INDEX IF EXISTS flow_runs_org_owner_type_idx`.execute(db)
    await db.schema.alterTable('flow_runs').dropColumn('owner_team_id').execute()
    await db.schema.alterTable('flow_runs').dropColumn('owner_user_id').execute()
    await db.schema.alterTable('flow_runs').dropColumn('owner_type').execute()
  },
})
