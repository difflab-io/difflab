import { sql } from 'kysely'
import { defineCloudMigration } from '../src/migrations.js'

// API -------------------------------------------------------------------------
/** Widen PostgreSQL metrics duration, token, and cost columns from INT4 (`integer`) to INT8 (`bigint`). */
export const migration0016BigintMetricsColumns = defineCloudMigration({
  name: '0016_bigint_metrics_columns',
  async up(db) {
    await sql`
      ALTER TABLE flow_runs
        ALTER COLUMN duration_ms TYPE bigint,
        ALTER COLUMN tokens_input TYPE bigint,
        ALTER COLUMN tokens_output TYPE bigint,
        ALTER COLUMN tokens_cached TYPE bigint,
        ALTER COLUMN cost_usd_micros TYPE bigint
    `.execute(db)

    await sql`
      ALTER TABLE flow_run_model_usage
        ALTER COLUMN tokens_input TYPE bigint,
        ALTER COLUMN tokens_output TYPE bigint,
        ALTER COLUMN tokens_cached TYPE bigint,
        ALTER COLUMN cost_usd_micros TYPE bigint
    `.execute(db)
  },
  async down(db) {
    await sql`
      ALTER TABLE flow_run_model_usage
        ALTER COLUMN tokens_input TYPE integer,
        ALTER COLUMN tokens_output TYPE integer,
        ALTER COLUMN tokens_cached TYPE integer,
        ALTER COLUMN cost_usd_micros TYPE integer
    `.execute(db)

    await sql`
      ALTER TABLE flow_runs
        ALTER COLUMN duration_ms TYPE integer,
        ALTER COLUMN tokens_input TYPE integer,
        ALTER COLUMN tokens_output TYPE integer,
        ALTER COLUMN tokens_cached TYPE integer,
        ALTER COLUMN cost_usd_micros TYPE integer
    `.execute(db)
  },
})
