import { taxonomyMigrationV017ToV018 } from './v0.17-to-v0.18-taxonomy.js'
import { progressLogsMigrationV030ToV031 } from './v0.30-to-v0.31-progress-logs.js'
import type { StoreMigration } from './define.js'

export {
  defineStoreMigration,
  runStoreMigrations,
  type RunStoreMigrationsOptions,
  type StoreMigration,
  type StoreMigrationApplyResult,
  type StoreMigrationCheckResult,
  type StoreMigrationContext,
} from './define.js'
export { taxonomyMigrationV017ToV018 } from './v0.17-to-v0.18-taxonomy.js'
export {
  migrateLegacyProgressLogs,
  progressLogsMigrationV030ToV031,
  type ProgressLogMigrationSummary,
} from './v0.30-to-v0.31-progress-logs.js'

// Constants -------------------------------------------------------------------
/** Ordered registry of version-to-version local Difflab store migrations. */
export const STORE_MIGRATIONS: readonly StoreMigration[] = [
  taxonomyMigrationV017ToV018,
  progressLogsMigrationV030ToV031,
]
