import { sql } from 'kysely'
import { defineCloudMigration } from '../src/migrations.js'

// API -------------------------------------------------------------------------
/** Add personal/org kind and owner_user_id on organizations, and unique username on users. */
export const migration0006NamespacesAndVisibility = defineCloudMigration({
  name: '0006_namespaces_and_visibility',
  async up(db) {
    await sql`
      ALTER TABLE organizations
      ADD COLUMN kind TEXT NOT NULL DEFAULT 'org'
      CHECK (kind IN ('personal', 'org'))
    `.execute(db)

    await sql`
      ALTER TABLE organizations
      ADD COLUMN owner_user_id TEXT NULL
      REFERENCES users(id) ON DELETE SET NULL
    `.execute(db)

    await sql`
      CREATE UNIQUE INDEX organizations_personal_owner_idx
      ON organizations (owner_user_id)
      WHERE kind = 'personal' AND owner_user_id IS NOT NULL
    `.execute(db)

    await sql`
      ALTER TABLE users
      ADD COLUMN username TEXT NULL
    `.execute(db)

    await sql`
      CREATE UNIQUE INDEX users_username_idx
      ON users (username)
      WHERE username IS NOT NULL
    `.execute(db)
  },
  async down(db) {
    await sql`DROP INDEX IF EXISTS users_username_idx`.execute(db)
    await sql`ALTER TABLE users DROP COLUMN IF EXISTS username`.execute(db)
    await sql`DROP INDEX IF EXISTS organizations_personal_owner_idx`.execute(db)
    await sql`ALTER TABLE organizations DROP COLUMN IF EXISTS owner_user_id`.execute(db)
    await sql`ALTER TABLE organizations DROP COLUMN IF EXISTS kind`.execute(db)
  },
})
