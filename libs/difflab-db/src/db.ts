import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { loadDifflabConfig, resolveDifflabPaths, type ApiMode } from 'difflab-config'
import { CamelCasePlugin, Kysely, PostgresDialect, sql } from 'kysely'
import pg from 'pg'
import { lstatOrNull } from 'utils/fsx'
import { createLibLogger } from 'utils/logx'
import { DifflabDbError } from './errors.js'
import { assertSchemaReady, migrateDatabase, MigrationError } from './migrations.js'
import { createArtifactQueries } from './queries/artifacts.js'
import { createAttributionQueries } from './queries/attribution.js'
import { createCatalogQueries } from './queries/catalog.js'
import { createExecutionQueries } from './queries/execution.js'
import { createGitRemoteQueries } from './queries/git-remotes.js'
import { createLocalProfileQueries } from './queries/local-profile.js'
import { createOrganizationQueries } from './queries/organizations.js'
import { createSandboxRunnerQueries } from './queries/sandbox-runners.js'
import { createSandboxQueries } from './queries/sandboxes.js'
import { createTeamQueries } from './queries/teams.js'
import { createUserQueries } from './queries/users.js'
import { createWebhookQueries } from './queries/webhooks.js'
import { createWorkspaceQueries } from './queries/workspaces.js'
import type { DifflabDatabase } from './schema/index.js'
import type { MetricsStore } from './stores/metrics-store.js'
import { PostgresMetricsStore } from './stores/postgres-metrics-store.js'
import { SqliteMetricsStore } from './stores/sqlite-metrics-store.js'

// Constants -------------------------------------------------------------------
const logger = createLibLogger(['difflab', 'db'])

// Types -----------------------------------------------------------------------
/** Connection target for opening or migrating a SQLite or PostgreSQL Difflab database. */
export type DatabaseConfig =
  { dialect: 'sqlite'; path: string } | { dialect: 'postgres'; connectionString: string }

/** Options for opening a `DifflabDb` according to local or cloud runtime mode. */
export type OpenDifflabDbOptions = {
  mode?: ApiMode
  stateDir?: string
  env?: NodeJS.ProcessEnv
}

// API -------------------------------------------------------------------------
/** Dual-dialect Difflab database client grouping workspaces, Git remotes, organizations, teams, and users queries. */
export class DifflabDb {
  readonly dialect: DatabaseConfig['dialect']
  readonly workspaces: ReturnType<typeof createWorkspaceQueries>
  readonly gitRemotes: ReturnType<typeof createGitRemoteQueries>
  readonly localProfile: ReturnType<typeof createLocalProfileQueries>
  readonly artifacts: ReturnType<typeof createArtifactQueries>
  readonly attribution: ReturnType<typeof createAttributionQueries>
  readonly catalog: ReturnType<typeof createCatalogQueries>
  readonly execution: ReturnType<typeof createExecutionQueries>
  readonly metrics: MetricsStore
  readonly sqliteMetrics: SqliteMetricsStore | null
  readonly organizations: ReturnType<typeof createOrganizationQueries>
  readonly sandboxes: ReturnType<typeof createSandboxQueries>
  readonly sandboxRunners: ReturnType<typeof createSandboxRunnerQueries>
  readonly teams: ReturnType<typeof createTeamQueries>
  readonly users: ReturnType<typeof createUserQueries>
  readonly webhooks: ReturnType<typeof createWebhookQueries>
  private readonly kysely: Kysely<DifflabDatabase>

  private constructor(kysely: Kysely<DifflabDatabase>, dialect: DatabaseConfig['dialect']) {
    this.dialect = dialect
    this.kysely = kysely
    this.workspaces = createWorkspaceQueries(kysely, dialect)
    this.gitRemotes = createGitRemoteQueries(kysely)
    this.localProfile = createLocalProfileQueries(kysely)
    this.artifacts = createArtifactQueries(kysely, dialect)
    this.attribution = createAttributionQueries(kysely, dialect)
    this.catalog = createCatalogQueries(kysely)
    this.execution = createExecutionQueries(kysely)
    const sqliteStore = dialect === 'sqlite' ? new SqliteMetricsStore(kysely) : null
    this.sqliteMetrics = sqliteStore
    this.metrics = sqliteStore ?? new PostgresMetricsStore(kysely)
    this.organizations = createOrganizationQueries(kysely, dialect)
    this.sandboxes = createSandboxQueries(kysely, dialect)
    this.sandboxRunners = createSandboxRunnerQueries(kysely, dialect)
    this.teams = createTeamQueries(kysely, dialect)
    this.users = createUserQueries(kysely, dialect)
    this.webhooks = createWebhookQueries(kysely)
  }

  /** Resolve a `DatabaseConfig` from `DATABASE_URL` or `DIFFLAB_HOME`. */
  static resolveConfig(env: NodeJS.ProcessEnv = process.env): DatabaseConfig {
    const config = loadDifflabConfig({ env })
    if (config.databaseUrl) {
      return { dialect: 'postgres', connectionString: config.databaseUrl }
    }
    return { dialect: 'sqlite', path: config.paths.database }
  }

  /** Open a raw Kysely handle for SQLite or PostgreSQL without running migrations. */
  static async connect(
    config: DatabaseConfig = DifflabDb.resolveConfig(),
    options: { createSqlite?: boolean } = {},
  ): Promise<Kysely<DifflabDatabase> | null> {
    if (config.dialect === 'sqlite') {
      return await connectSqlite(config.path, options)
    }
    return connectPg(config.connectionString)
  }

  /** Apply all pending dialect-applicable migrations to `config`. */
  static migrate(config?: DatabaseConfig): Promise<string[]> {
    return migrateDatabase(config)
  }

  /** Open an already-migrated `DifflabDb` for `config`, failing if schema migrations are missing. */
  static async fromConfig(config: DatabaseConfig = DifflabDb.resolveConfig()): Promise<DifflabDb> {
    const kysely = await DifflabDb.connect(config, { createSqlite: false })
    if (!kysely) {
      throw new MigrationError(
        `SQLite database does not exist: ${config.dialect === 'sqlite' ? config.path : ''}`,
      )
    }
    try {
      await assertSchemaReady(kysely, config.dialect)
    } catch (error) {
      await kysely.destroy()
      throw error
    }
    return new DifflabDb(kysely, config.dialect)
  }

  /** Open a `DifflabDb` for either `cloud` (PostgreSQL) or `local` (SQLite) mode. */
  static async open(options: OpenDifflabDbOptions = {}): Promise<DifflabDb> {
    const env = options.env ?? process.env
    const config = loadDifflabConfig({ env })
    const mode = options.mode ?? config.mode
    if (mode === 'cloud') {
      if (!config.databaseUrl) {
        throw new DifflabDbError('DATABASE_URL must be set when starting difflab-web in cloud mode')
      }
      return await DifflabDb.fromConfig({
        dialect: 'postgres',
        connectionString: config.databaseUrl,
      })
    }
    return await openLocalDatabase(options.stateDir)
  }

  /** Verify that database connectivity and applied migrations match the expected schema. */
  async checkSchemaReady(): Promise<void> {
    await assertSchemaReady(this.kysely, this.dialect)
  }

  /** Close the underlying SQLite handle or PostgreSQL connection pool. */
  close(): Promise<void> {
    return this.kysely.destroy()
  }
}

/** Return true if `error` represents a SQLite or PostgreSQL (`23505`) unique-constraint violation. */
export function isUniqueConstraintError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  if ('code' in error && error.code === '23505') return true
  return (
    error instanceof Error &&
    /SQLITE_CONSTRAINT|UNIQUE constraint failed|duplicate key value/i.test(error.message)
  )
}

// Helpers ---------------------------------------------------------------------
async function openLocalDatabase(stateDir?: string): Promise<DifflabDb> {
  const paths = stateDir ? loadDifflabConfig({ root: stateDir }).paths : resolveDifflabPaths()
  const existing = await lstatOrNull(paths.database)
  if (!existing) {
    const applied = await DifflabDb.migrate({ dialect: 'sqlite', path: paths.database })
    const db = await DifflabDb.fromConfig({ dialect: 'sqlite', path: paths.database })
    try {
      const { seedFromLegacyIfPresent } = await import('./legacy-seed.js')
      const seeded = await seedFromLegacyIfPresent(db, paths.legacyDatabase)
      logger.info('difflab-db.local.initialized', {
        path: paths.database,
        applied,
        seeded_projects: seeded,
      })
      return db
    } catch (error) {
      await db.close()
      throw error
    }
  }
  const existingKysely = await DifflabDb.connect(
    { dialect: 'sqlite', path: paths.database },
    { createSqlite: false },
  )
  if (existingKysely) {
    let hasMigrationTable: boolean
    try {
      const tables = await existingKysely.introspection.getTables({
        withInternalKyselyTables: true,
      })
      hasMigrationTable = tables.some((table) => table.name === 'kysely_migration')
    } finally {
      await existingKysely.destroy()
    }
    if (hasMigrationTable) {
      const applied = await DifflabDb.migrate({ dialect: 'sqlite', path: paths.database })
      if (applied.length > 0) {
        logger.info('difflab-db.local.migrated', {
          path: paths.database,
          applied,
        })
      }
    }
  }
  return await DifflabDb.fromConfig({ dialect: 'sqlite', path: paths.database })
}

async function connectSqlite(
  sqlitePath: string,
  options: { createSqlite?: boolean } = {},
): Promise<Kysely<DifflabDatabase> | null> {
  const createSqlite = options.createSqlite ?? false
  const existing = await lstatOrNull(sqlitePath)
  if (existing && (!existing.isFile() || existing.isSymbolicLink())) {
    throw new DifflabDbError(`Refusing non-regular SQLite database path: ${sqlitePath}`)
  }
  if (!existing && !createSqlite) return null
  if (createSqlite) {
    await mkdir(dirname(sqlitePath), { recursive: true })
  }
  // TODO(DIFF-325): Split bun:sqlite adapter into a dedicated entrypoint/package so this dynamic import can be removed.
  const { BunSqliteDialect } = await import('kysely-bun-worker/normal')
  const db = new Kysely<DifflabDatabase>({
    dialect: new BunSqliteDialect({
      url: sqlitePath,
      dbOptions: { create: createSqlite, strict: true },
    }),
    plugins: [new CamelCasePlugin()],
  })
  try {
    await sql`PRAGMA busy_timeout = 5000`.execute(db)
    await sql`PRAGMA journal_mode = WAL`.execute(db)
    await sql`PRAGMA foreign_keys = ON`.execute(db)
    return db
  } catch (error) {
    await db.destroy()
    throw error
  }
}

function connectPg(connectionString: string): Kysely<DifflabDatabase> {
  // Parse PostgreSQL INT8 / BIGINT (OID 20) as JS numbers instead of strings for metrics counters.
  pg.types.setTypeParser(20, (value) => Number(value))
  const rawMax = Number(process.env.DIFFLAB_PG_POOL_MAX)
  const pool = new pg.Pool({
    connectionString,
    ...(Number.isInteger(rawMax) && rawMax > 0 ? { max: rawMax } : {}),
  })
  return new Kysely<DifflabDatabase>({
    dialect: new PostgresDialect({ pool }),
    plugins: [new CamelCasePlugin()],
  })
}
