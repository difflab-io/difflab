import { sql, type Kysely } from 'kysely'
import { Migrator, type Migration } from 'kysely/migration'
import { migration0001Initial } from '../migrations/0001_initial.js'
import { migration0002CloudTenancy } from '../migrations/0002_cloud_tenancy.js'
import { migration0003OrgsAndTeams } from '../migrations/0003_orgs_and_teams.js'
import { migration0004ProjectsToWorkspaces } from '../migrations/0004_projects_to_workspaces.js'
import { migration0005OrgRls } from '../migrations/0005_org_rls.js'
import { migration0006NamespacesAndVisibility } from '../migrations/0006_namespaces_and_visibility.js'
import { migration0007WorkspaceVisibilityLocal } from '../migrations/0007_workspace_visibility_local.js'
import { migration0008ArtifactsIndex } from '../migrations/0008_artifacts_index.js'
import { migration0009WorkspaceAppearance } from '../migrations/0009_workspace_appearance.js'
import { migration0010Sandboxes } from '../migrations/0010_sandboxes.js'
import { migration0011FlowRuns } from '../migrations/0011_flow_runs.js'
import { migration0012MetricsRollupsAndAttribution } from '../migrations/0012_metrics_rollups_and_attribution.js'
import { migration0013FlowOwnershipAndModelUsage } from '../migrations/0013_flow_ownership_and_model_usage.js'
import { migration0014FlowRunModelUsageRls } from '../migrations/0014_flow_run_model_usage_rls.js'
import { migration0015MetricsCatalogs } from '../migrations/0015_metrics_catalogs.js'
import { migration0016BigintMetricsColumns } from '../migrations/0016_bigint_metrics_columns.js'
import { migration0017SandboxRunnersAndDispatchQueue } from '../migrations/0017_sandbox_runners_and_dispatch_queue.js'
import { migration0018SandboxRunnersRls } from '../migrations/0018_sandbox_runners_rls.js'
import { migration0019DispatchJobBranch } from '../migrations/0019_dispatch_job_branch.js'
import { migration0020UserOidcIdentities } from '../migrations/0020_user_oidc_identities.js'
import { migration0021FlowRunsRuntimeColumns } from '../migrations/0021_flow_runs_runtime_columns.js'
import { migration0022SandboxConnectrpc } from '../migrations/0022_sandbox_connectrpc.js'
import { migration0023WebhooksOutbox } from '../migrations/0023_webhooks_outbox.js'
import { DifflabDb, type DatabaseConfig } from './db.js'
import { DifflabDbError } from './errors.js'
import type { CoreDatabase, DifflabDatabase } from './schema/index.js'

// Constants -------------------------------------------------------------------
const MIGRATION_TABLE = 'kysely_migration'

// Types -----------------------------------------------------------------------
/** Scope tag indicating whether a migration runs on both dialects (`shared`) or PostgreSQL only (`cloud`). */
export type MigrationType = 'shared' | 'cloud'

/** Chronological migration entry tagged with its target dialect scope. */
export type TaggedMigration = {
  name: string
  migrationType: MigrationType
  migration: Migration
}

/** Error thrown when schema initialization, migration execution, or readiness checks fail. */
export class MigrationError extends DifflabDbError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'MigrationError'
  }
}

// API -------------------------------------------------------------------------
/** Define a `shared` migration typed strictly against `CoreDatabase` tables. */
export function defineSharedMigration(spec: {
  name: string
  up: (db: Kysely<CoreDatabase>) => Promise<void>
  down?: (db: Kysely<CoreDatabase>) => Promise<void>
}): TaggedMigration {
  return {
    name: spec.name,
    migrationType: 'shared',
    migration: {
      up: (db) => spec.up(db as Kysely<CoreDatabase>),
      down: spec.down ? (db) => spec.down!(db as Kysely<CoreDatabase>) : undefined,
    },
  }
}

/** Define a `cloud`-only PostgreSQL migration typed against the full `DifflabDatabase`. */
export function defineCloudMigration(spec: {
  name: string
  up: (db: Kysely<DifflabDatabase>) => Promise<void>
  down?: (db: Kysely<DifflabDatabase>) => Promise<void>
}): TaggedMigration {
  return {
    name: spec.name,
    migrationType: 'cloud',
    migration: {
      up: (db) => spec.up(db as Kysely<DifflabDatabase>),
      down: spec.down ? (db) => spec.down!(db as Kysely<DifflabDatabase>) : undefined,
    },
  }
}

/** Apply all pending dialect-applicable migrations to `config` and return newly applied names. */
export async function migrateDatabase(config?: DatabaseConfig): Promise<string[]> {
  const resolved = config ?? DifflabDb.resolveConfig()
  const db = await DifflabDb.connect(resolved, { createSqlite: true })
  if (!db) {
    throw new MigrationError('Could not open database for migration')
  }
  try {
    const migrator = createMigrator(db, resolved.dialect)
    const { error, results } = await migrator.migrateToLatest()
    if (error) {
      throw new MigrationError(
        error instanceof Error ? error.message : `Migration failed: ${String(error)}`,
        { cause: error },
      )
    }
    return (results ?? []).filter((r) => r.status === 'Success').map((r) => r.migrationName)
  } finally {
    await db.destroy()
  }
}

/** Verify that `kysely_migration` exists and contains every applicable migration without mutating schema. */
export async function assertSchemaReady(
  db: Kysely<DifflabDatabase>,
  dialect: DatabaseConfig['dialect'],
): Promise<void> {
  const tables = await db.introspection.getTables({ withInternalKyselyTables: true })
  if (!tables.some((table) => table.name === MIGRATION_TABLE)) {
    throw new MigrationError('Database schema is not initialized; run migrations first')
  }
  const { rows } = await sql<{ name: string }>`SELECT name FROM kysely_migration`.execute(db)
  const applied = new Set(rows.map((row) => row.name))
  const pending = getApplicableMigrations(dialect)
    .filter((entry) => !applied.has(entry.name))
    .map((entry) => entry.name)
  if (pending.length > 0) {
    throw new MigrationError(`Database has unapplied migrations: ${pending.join(', ')}`)
  }
}

// Helpers ---------------------------------------------------------------------
function getAllMigrations(): readonly TaggedMigration[] {
  return [
    migration0001Initial,
    migration0002CloudTenancy,
    migration0003OrgsAndTeams,
    migration0004ProjectsToWorkspaces,
    migration0005OrgRls,
    migration0006NamespacesAndVisibility,
    migration0007WorkspaceVisibilityLocal,
    migration0008ArtifactsIndex,
    migration0009WorkspaceAppearance,
    migration0010Sandboxes,
    migration0011FlowRuns,
    migration0012MetricsRollupsAndAttribution,
    migration0013FlowOwnershipAndModelUsage,
    migration0014FlowRunModelUsageRls,
    migration0015MetricsCatalogs,
    migration0016BigintMetricsColumns,
    migration0017SandboxRunnersAndDispatchQueue,
    migration0018SandboxRunnersRls,
    migration0019DispatchJobBranch,
    migration0020UserOidcIdentities,
    migration0021FlowRunsRuntimeColumns,
    migration0022SandboxConnectrpc,
    migration0023WebhooksOutbox,
  ]
}

function getApplicableMigrations(dialect: DatabaseConfig['dialect']): TaggedMigration[] {
  return getAllMigrations().filter(
    (entry) => dialect === 'postgres' || entry.migrationType === 'shared',
  )
}

function createMigrator(db: Kysely<DifflabDatabase>, dialect: DatabaseConfig['dialect']): Migrator {
  const applicable = getApplicableMigrations(dialect)
  return new Migrator({
    db,
    provider: {
      async getMigrations(): Promise<Record<string, Migration>> {
        return Object.fromEntries(applicable.map((entry) => [entry.name, entry.migration]))
      },
    },
  })
}
