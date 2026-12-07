import { defineSharedMigration } from '../src/migrations.js'

// API -------------------------------------------------------------------------
/** Add nullable icon and color columns to workspaces for LGTM-style workspace appearance. */
export const migration0009WorkspaceAppearance = defineSharedMigration({
  name: '0009_workspace_appearance',
  async up(db) {
    await db.schema.alterTable('workspaces').addColumn('icon', 'text').execute()
    await db.schema.alterTable('workspaces').addColumn('color', 'text').execute()
  },
  async down(db) {
    await db.schema.alterTable('workspaces').dropColumn('color').execute()
    await db.schema.alterTable('workspaces').dropColumn('icon').execute()
  },
})
