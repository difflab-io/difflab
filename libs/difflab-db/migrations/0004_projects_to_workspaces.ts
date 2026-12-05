import { defineSharedMigration } from '../src/migrations.js'

// API -------------------------------------------------------------------------
export const migration0004ProjectsToWorkspaces = defineSharedMigration({
  name: '0004_projects_to_workspaces',
  async up(db) {
    await db.schema.dropIndex('projects_workspace_key_unique').execute()
    await db.schema.dropIndex('git_remotes_workspace_url_unique').execute()
    await db.schema.dropIndex('git_remotes_workspace_project_slug_unique').execute()

    await db.schema.alterTable('projects').renameColumn('workspace_id', 'organization_id').execute()
    await db.schema.alterTable('projects').renameTo('workspaces').execute()

    await db.schema
      .createIndex('workspaces_org_key_unique')
      .on('workspaces')
      .columns(['organization_id', 'key'])
      .unique()
      .execute()

    await db.schema
      .alterTable('git_remotes')
      .renameColumn('workspace_id', 'organization_id')
      .execute()
    await db.schema.alterTable('git_remotes').renameColumn('project_id', 'workspace_id').execute()
    await db.schema.alterTable('git_remotes').renameColumn('project_key', 'workspace_key').execute()

    await db.schema
      .createIndex('git_remotes_org_url_unique')
      .on('git_remotes')
      .columns(['organization_id', 'remote_url'])
      .unique()
      .execute()

    await db.schema
      .createIndex('git_remotes_org_workspace_slug_unique')
      .on('git_remotes')
      .columns(['organization_id', 'workspace_id', 'slug'])
      .unique()
      .execute()
  },
  async down(db) {
    await db.schema.dropIndex('git_remotes_org_workspace_slug_unique').execute()
    await db.schema.dropIndex('git_remotes_org_url_unique').execute()
    await db.schema.dropIndex('workspaces_org_key_unique').execute()

    await db.schema.alterTable('git_remotes').renameColumn('workspace_key', 'project_key').execute()
    await db.schema.alterTable('git_remotes').renameColumn('workspace_id', 'project_id').execute()
    await db.schema
      .alterTable('git_remotes')
      .renameColumn('organization_id', 'workspace_id')
      .execute()

    await db.schema.alterTable('workspaces').renameTo('projects').execute()
    await db.schema.alterTable('projects').renameColumn('organization_id', 'workspace_id').execute()

    await db.schema
      .createIndex('projects_workspace_key_unique')
      .on('projects')
      .columns(['workspace_id', 'key'])
      .unique()
      .execute()

    await db.schema
      .createIndex('git_remotes_workspace_url_unique')
      .on('git_remotes')
      .columns(['workspace_id', 'remote_url'])
      .unique()
      .execute()

    await db.schema
      .createIndex('git_remotes_workspace_project_slug_unique')
      .on('git_remotes')
      .columns(['workspace_id', 'project_id', 'slug'])
      .unique()
      .execute()
  },
})
