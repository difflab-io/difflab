import type { DifflabConfig } from 'difflab-config'

// Types -----------------------------------------------------------------------
/** Execution context shared by versioned Difflab CLI store migrations. */
export type StoreMigrationContext = {
  readonly config: DifflabConfig
  readonly cwd: string
  readonly removeLegacy?: boolean
}

/** Dry-run inspection result produced by a versioned store migration. */
export type StoreMigrationCheckResult = {
  readonly pending: readonly string[]
  readonly emptyMessage: string
  readonly headerMessage: string
}

/** Result produced when applying a versioned store migration. */
export type StoreMigrationApplyResult = {
  readonly appliedCount: number
  readonly messages: readonly string[]
  readonly emptyMessage: string
}

/** Contract for one version-to-version local Difflab store migration. */
export type StoreMigration = {
  readonly id: string
  readonly fromVersion: string
  readonly toVersion: string
  readonly description: string
  readonly optIn: boolean
  readonly check: (ctx: StoreMigrationContext) => Promise<StoreMigrationCheckResult>
  readonly apply: (ctx: StoreMigrationContext) => Promise<StoreMigrationApplyResult>
}

/** Options controlling which registered migrations run and in what mode. */
export type RunStoreMigrationsOptions = StoreMigrationContext & {
  readonly check?: boolean
  readonly includeOptInIds?: readonly string[]
  readonly onlyIds?: readonly string[]
  readonly write: (message: string) => void
}

// API -------------------------------------------------------------------------
/** Define a versioned local Difflab store migration registered in `STORE_MIGRATIONS`. */
export function defineStoreMigration(migration: StoreMigration): StoreMigration {
  return migration
}

/** Run selected versioned store migrations in registry order in dry-run (`check`) or apply mode. */
export async function runStoreMigrations(
  migrations: readonly StoreMigration[],
  options: RunStoreMigrationsOptions,
): Promise<void> {
  const onlySet = options.onlyIds ? new Set(options.onlyIds) : null
  const optInSet = new Set(options.includeOptInIds ?? [])
  const selected = migrations.filter((migration) => {
    if (onlySet) return onlySet.has(migration.id)
    return !migration.optIn || optInSet.has(migration.id)
  })

  for (const migration of selected) {
    if (options.check) {
      const result = await migration.check(options)
      if (result.pending.length === 0) {
        options.write(result.emptyMessage)
      } else {
        options.write(result.headerMessage)
        for (const item of result.pending) {
          options.write(`  - ${item}`)
        }
      }
      continue
    }

    const result = await migration.apply(options)
    for (const line of result.messages) {
      options.write(line)
    }
    if (result.appliedCount === 0 && result.messages.length === 0) {
      options.write(result.emptyMessage)
    }
  }
}
