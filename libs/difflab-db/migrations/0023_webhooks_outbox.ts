import { sql } from 'kysely'
import { defineSharedMigration } from '../src/migrations.js'

// API -------------------------------------------------------------------------
/** Add ADR 0010 webhook outbox, loop suppression, cooldown, and redaction columns on SQLite and PostgreSQL. */
export const migration0023WebhooksOutbox = defineSharedMigration({
  name: '0023_webhooks_outbox',
  async up(db) {
    await db.schema
      .alterTable('webhook_trigger_rules')
      .addColumn('cooldown_seconds', 'integer', (col) => col.notNull().defaultTo(60))
      .execute()
    await db.schema
      .alterTable('webhook_trigger_rules')
      .addColumn('allow_bot_actors', 'integer', (col) => col.notNull().defaultTo(0))
      .execute()

    await db.schema.alterTable('webhook_deliveries').addColumn('actor_ref', 'text').execute()
    await db.schema
      .alterTable('webhook_deliveries')
      .addColumn('suppressed_reason', 'text')
      .execute()
    await db.schema
      .alterTable('webhook_deliveries')
      .addColumn('payload_summary_json', 'text')
      .execute()
    await db.schema
      .alterTable('webhook_deliveries')
      .addColumn('retry_count', 'integer', (col) => col.notNull().defaultTo(0))
      .execute()
    await db.schema.alterTable('webhook_deliveries').addColumn('next_retry_at', 'text').execute()
    await db.schema.alterTable('webhook_deliveries').addColumn('request_id', 'text').execute()

    await sql`
      CREATE INDEX webhook_deliveries_outbox_retry_idx
      ON webhook_deliveries (status, next_retry_at)
      WHERE status = 'retry_pending'
    `.execute(db)

    await sql`
      CREATE INDEX webhook_deliveries_received_at_idx
      ON webhook_deliveries (received_at)
    `.execute(db)
  },
  async down(db) {
    await sql`DROP INDEX IF EXISTS webhook_deliveries_received_at_idx`.execute(db)
    await sql`DROP INDEX IF EXISTS webhook_deliveries_outbox_retry_idx`.execute(db)

    await db.schema.alterTable('webhook_deliveries').dropColumn('request_id').execute()
    await db.schema.alterTable('webhook_deliveries').dropColumn('next_retry_at').execute()
    await db.schema.alterTable('webhook_deliveries').dropColumn('retry_count').execute()
    await db.schema.alterTable('webhook_deliveries').dropColumn('payload_summary_json').execute()
    await db.schema.alterTable('webhook_deliveries').dropColumn('suppressed_reason').execute()
    await db.schema.alterTable('webhook_deliveries').dropColumn('actor_ref').execute()

    await db.schema.alterTable('webhook_trigger_rules').dropColumn('allow_bot_actors').execute()
    await db.schema.alterTable('webhook_trigger_rules').dropColumn('cooldown_seconds').execute()
  },
})
