import { sql } from 'kysely'
import { defineCloudMigration } from '../src/migrations.js'

// API -------------------------------------------------------------------------
/** Create PostgreSQL-only `user_oidc_identities` decoupling internal `users.id` UUIDs from `(oidc_issuer, oidc_sub)`. */
export const migration0020UserOidcIdentities = defineCloudMigration({
  name: '0020_user_oidc_identities',
  async up(db) {
    await db.schema
      .createTable('user_oidc_identities')
      .addColumn('id', 'text', (col) => col.primaryKey())
      .addColumn('user_id', 'text', (col) =>
        col.notNull().references('users.id').onDelete('cascade'),
      )
      .addColumn('oidc_issuer', 'text', (col) => col.notNull())
      .addColumn('oidc_sub', 'text', (col) => col.notNull())
      .addColumn('email_at_link', 'text')
      .addColumn('linked_at', 'text', (col) => col.notNull())
      .execute()

    await sql`
      CREATE UNIQUE INDEX user_oidc_identities_issuer_sub_idx
      ON user_oidc_identities (oidc_issuer, oidc_sub)
    `.execute(db)

    await sql`
      CREATE INDEX user_oidc_identities_user_idx
      ON user_oidc_identities (user_id)
    `.execute(db)
  },
  async down(db) {
    await db.schema.dropTable('user_oidc_identities').ifExists().execute()
  },
})
