import { defineSharedMigration } from '../src/migrations.js'
import {
  DEFAULT_AGENT_CATALOG_SEEDS,
  DEFAULT_HARNESS_CATALOG_SEEDS,
  DEFAULT_MODEL_PRICING_SEEDS,
} from '../src/schema/catalog.js'

// API -------------------------------------------------------------------------
/** Create and seed DB-backed `agent_catalog`, `harness_catalog`, and `model_pricing_catalog` tables. */
export const migration0015MetricsCatalogs = defineSharedMigration({
  name: '0015_metrics_catalogs',
  async up(db) {
    await db.schema
      .createTable('agent_catalog')
      .ifNotExists()
      .addColumn('slug', 'text', (col) => col.primaryKey())
      .addColumn('display_name', 'text', (col) => col.notNull())
      .addColumn('kind', 'text', (col) => col.notNull().defaultTo('managed_agent'))
      .addColumn('aliases_json', 'text', (col) => col.notNull().defaultTo('[]'))
      .addColumn('color', 'text', (col) => col.notNull().defaultTo('#94a3b8'))
      .addColumn('icon_url', 'text')
      .addColumn('updated_at', 'text', (col) => col.notNull())
      .execute()

    await db.schema
      .createTable('harness_catalog')
      .ifNotExists()
      .addColumn('slug', 'text', (col) => col.primaryKey())
      .addColumn('display_name', 'text', (col) => col.notNull())
      .addColumn('aliases_json', 'text', (col) => col.notNull().defaultTo('[]'))
      .addColumn('color', 'text', (col) => col.notNull().defaultTo('#94a3b8'))
      .addColumn('icon_url', 'text')
      .addColumn('updated_at', 'text', (col) => col.notNull())
      .execute()

    await db.schema
      .createTable('model_pricing_catalog')
      .ifNotExists()
      .addColumn('family', 'text', (col) => col.primaryKey())
      .addColumn('provider', 'text', (col) => col.notNull())
      .addColumn('match_pattern', 'text', (col) => col.notNull())
      .addColumn('priority', 'integer', (col) => col.notNull().defaultTo(100))
      .addColumn('input_usd_per_million', 'double precision', (col) => col.notNull())
      .addColumn('cached_input_usd_per_million', 'double precision', (col) => col.notNull())
      .addColumn('output_usd_per_million', 'double precision', (col) => col.notNull())
      .addColumn('icon_url', 'text')
      .addColumn('updated_at', 'text', (col) => col.notNull())
      .execute()

    for (const seed of DEFAULT_AGENT_CATALOG_SEEDS) {
      await db
        .insertInto('agent_catalog')
        .values(seed)
        .onConflict((oc) => oc.column('slug').doNothing())
        .execute()
    }

    for (const seed of DEFAULT_HARNESS_CATALOG_SEEDS) {
      await db
        .insertInto('harness_catalog')
        .values(seed)
        .onConflict((oc) => oc.column('slug').doNothing())
        .execute()
    }

    for (const seed of DEFAULT_MODEL_PRICING_SEEDS) {
      await db
        .insertInto('model_pricing_catalog')
        .values(seed)
        .onConflict((oc) => oc.column('family').doNothing())
        .execute()
    }
  },
  async down(db) {
    await db.schema.dropTable('model_pricing_catalog').ifExists().execute()
    await db.schema.dropTable('harness_catalog').ifExists().execute()
    await db.schema.dropTable('agent_catalog').ifExists().execute()
  },
})
