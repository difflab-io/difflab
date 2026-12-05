import { defineSharedMigration } from '../src/migrations.js'

// API -------------------------------------------------------------------------
/** Add workspace visibility column and local_profile table for Git-derived local handles. */
export const migration0007WorkspaceVisibilityLocal = defineSharedMigration({
  name: '0007_workspace_visibility_local',
  async up(db) {
    await db.schema
      .alterTable('workspaces')
      .addColumn('visibility', 'text', (col) => col.notNull().defaultTo('private'))
      .execute()

    await db.schema
      .createTable('local_profile')
      .addColumn('id', 'text', (col) => col.primaryKey())
      .addColumn('handle', 'text', (col) => col.notNull())
      .addColumn('display_name', 'text', (col) => col.notNull())
      .addColumn('email', 'text')
      .addColumn('source', 'text', (col) => col.notNull().defaultTo('fallback'))
      .addColumn('updated_at', 'text', (col) => col.notNull())
      .execute()
  },
  async down(db) {
    await db.schema.dropTable('local_profile').ifExists().execute()
    await db.schema.alterTable('workspaces').dropColumn('visibility').execute()
  },
})
