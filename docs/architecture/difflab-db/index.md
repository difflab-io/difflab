# Difflab DB: software architecture

## Overview

`libs/difflab-db` is Difflab's greenfield dual-dialect persistence library built on Kysely (a type-safe TypeScript SQL query builder) and Zod entity schemas. It backs `difflab-web` and offline `difflab-cli` over local SQLite (`$DIFFLAB_HOME/local.sqlite` via `bun:sqlite`) and cloud PostgreSQL (`pg.Pool`). Legacy `v0.13.0` SQLite access stays frozen in `libs/difflab-db-legacy` (`difflab.sqlite`) and is encapsulated inside `openLocalDifflabDb` so installed `v0.13.0` and current CLI or MCP binaries coexist on the same machine without in-place schema changes.

## Requirement

### Functional

- Clients can persist and query workspaces and Git remotes identically against local single-user storage or hosted multi-tenant storage.
- Cloud deployments model top-level organizations (with unique handles/slugs), teams (including an automatic org-level default team), users, and memberships.
- Existing `local.sqlite` databases auto-apply pending shared migrations on open, and first-time local users seamlessly inherit existing `v0.13.0` projects as workspaces without modifying or breaking their legacy database file.
- Uninitialized or out-of-date remote PostgreSQL databases fail fast on open without creating partial state, while databases migrated by newer versions remain readable.

### Non-Functional

- Local CLI and MCP sessions open the database in milliseconds and tolerate concurrent local readers and writers without a background server.
- Hosted deployments isolate tenant data strictly and serialize concurrent schema migrations safely without data corruption.

## Design

### Components and Responsibilities

```mermaid
flowchart LR
  Caller["apps/difflab-cli / apps/difflab-web"] -->|"DifflabDb.open"| DB["src/db.ts<br/>(DifflabDb)"]
  DB --> Mig["src/migrations.ts<br/>(migrateDatabase + assertSchemaReady)"]
  DB --> Seed["src/legacy-seed.ts<br/>(readonly difflab-db-legacy)"]
  DB --> Schema["src/schema/<br/>(Zod entities + table row types)"]
  DB --> WQ["src/queries/workspaces.ts"]
  DB --> GQ["src/queries/git-remotes.ts"]
  DB --> OQ["src/queries/organizations.ts"]
  DB --> TQ["src/queries/teams.ts"]
  DB --> UQ["src/queries/users.ts"]
  Mig --> M1["0001_initial (shared)"]
  Mig --> M2["0002_cloud_tenancy (cloud)"]
  Mig --> M3["0003_orgs_and_teams (cloud)"]
  Mig --> M4["0004_projects_to_workspaces (shared)"]
  Mig --> M5["0005_org_rls (cloud)"]
  Mig --> M6["0006_namespaces_and_visibility (cloud)"]
  Mig --> M7["0007_workspace_visibility_local (shared)"]
  Mig --> M8["0008_artifacts_index (cloud)"]
  Mig --> M9["0009_workspace_appearance (shared)"]
```

- `src/index.ts` is a pure re-export barrel; types are colocated with the modules that own them (`db.ts`, `migrations.ts`, `schema/`).
- `src/db.ts` exports the `DifflabDb` class (`DifflabDb.open`, `DifflabDb.fromConfig`, `DifflabDb.connect`, `DifflabDb.migrate`, `DifflabDb.resolveConfig`) plus `isUniqueConstraintError`.
- `src/schema/` (`common.ts`, `workspace.ts`, `git-remote.ts`, `organization.ts`, `team.ts`, `user.ts`) defines Zod table models via `defineModel(...)` (`utils/model`), mapped directly to Kysely tables via `CamelCasePlugin` with zero row-to-entity translation layers.
- `src/migrations.ts` holds `ALL_MIGRATIONS` from top-level `libs/difflab-db/migrations/`, filters by `migrationType: 'shared' | 'cloud'`, and verifies schema readiness; `mise run //libs/difflab-db:migrate` invokes `DifflabDb.migrate()` directly without a bespoke CLI script.
- `src/queries/` groups thin query modules for `workspaces`, `git-remotes`, `organizations`, `teams`, and `users`.

### Data and Control Flow

```mermaid
flowchart LR
  Config["DatabaseConfig / Env"] --> Open["migrateDatabase(config)"]
  Open --> Check{"resolved dialect"}
  Check -->|"sqlite"| SharedOnly["Select migrationType === 'shared'"]
  Check -->|"postgres"| All["Select shared + cloud migrations"]
  SharedOnly --> KyselyMig["Kysely Migrator -> kysely_migration"]
  All --> KyselyMig
```

When `DifflabDb.fromConfig(config)` runs, `DifflabDb.connect` opens the dialect without creating missing SQLite files and calls `assertSchemaReady`, which inspects `kysely_migration` read-only without constructing a `Migrator` (preventing accidental table creation on unmigrated files). For local CLI commands, `stdio` MCP sessions, and local `difflab server up`, `DifflabDb.open({ mode: 'local' })` creates `$DIFFLAB_HOME/local.sqlite` when missing, applies any pending shared migrations automatically on open, and imports sibling `difflab.sqlite` once via internal `src/legacy-seed.ts`.

### Interfaces and Contracts

```mermaid
erDiagram
  organizations ||--o{ organization_members : "has"
  users ||--o{ organization_members : "joins"
  organizations ||--o{ teams : "owns"
  teams ||--o{ team_members : "has"
  users ||--o{ team_members : "joins"
  organizations ||--o{ workspaces : "scopes (logical 'local' on SQLite)"
  workspaces ||--o{ git_remotes : "owns"

  organizations {
    text id PK
    text slug UK
    text name
    text created_at
  }
  users {
    text id PK
    text email UK
    text display_name
    text created_at
  }
  organization_members {
    text organization_id PK
    text user_id PK
    text role
    text created_at
  }
  teams {
    text id PK
    text organization_id FK
    text slug
    text name
    boolean is_default
    text created_at
  }
  team_members {
    text team_id PK
    text user_id PK
    text organization_id FK
    text role
    text created_at
  }
  workspaces {
    text id PK
    text organization_id
    text key
    text name
    text visibility
    text icon
    text color
    text created_by_user_id
    text created_at
  }
  git_remotes {
    text id PK
    text organization_id
    text workspace_id FK
    text workspace_key
    text remote_url
    text slug
    text created_by_user_id
    text created_at
  }
```

```ts
export type MigrationType = 'shared' | 'cloud'
export type ActorContext = { organizationId: string; userId: string | null }

export type DatabaseConfig =
  { dialect: 'sqlite'; path: string } | { dialect: 'postgres'; connectionString: string }
```

## Implementation

### Compile-Time Migration Type Safety and Standalone Embedding

`defineSharedMigration` types `up` and `down` against `Kysely<CoreDatabase>` (`projects` and `git_remotes` only), preventing shared SQLite migrations from referencing cloud-only tables at compile time. `defineCloudMigration` types against `Kysely<DifflabDatabase>` (`CoreDatabase & CloudDatabase`). Numbered migrations live at `libs/difflab-db/migrations/` outside `src/` following conventional layout while being statically imported by `src/migrations.ts` so `bun build` embeds them in standalone local bundles and runs them identically against remote PostgreSQL in CI.

### Encapsulated Legacy Seeding

`src/legacy-seed.ts` keeps `libs/difflab-db-legacy` hidden inside `libs/difflab-db` so `apps/difflab-api` and `apps/difflab-cli` have zero direct imports from the legacy v1 store.

### Dual-Dialect Testing with Wire-Protocol PGlite

`src/db.spec.ts` runs dual-dialect migration, workspace-isolation, and PostgreSQL tenancy contracts against both `bun:sqlite` and a real PostgreSQL wire socket backed by `@electric-sql/pglite` + `@electric-sql/pglite-socket`, exercising `pg.Pool` without Docker or test-only branches in `src/db.ts`.

## References

- Project and Git remote queries and indexes: [projects.md](./projects.md)
- Cloud workspace, user, and membership queries and RLS: [workspaces-and-users.md](./workspaces-and-users.md)
- CLI consumer architecture: [../difflab-cli/index.md](../difflab-cli/index.md)

## Namespaces, Visibility, Local Profile, and Artifacts Index (Migrations 0006–0008)

- `0006_namespaces_and_visibility` (`cloud`): adds `organizations.kind` (`personal | org`), `organizations.owner_user_id`, and `users.username`. `RESERVED_HANDLES` (`difflab-db/handles`) blocks reserved platform, taxonomy, VCS, and wiki slugs.
- `0007_workspace_visibility_local` (`shared`): adds `workspaces.visibility` (`private | public`) and the single-row `local_profile` table for Git-derived local handles.
- `0008_artifacts_index` (`cloud`): creates the RLS-protected `artifacts` metadata index table keyed by `(organization_id, workspace_key, repo_slug, created_by_user_id, kind, slug)`.
- `transferWorkspace` moves `workspaces`, `git_remotes`, and `artifacts` atomically for `personal -> org` and `org -> org` transfers and rejects `org -> personal` transfers with `WorkspaceTransferForbiddenError`.

## Workstations, Sandboxes, and Org Vault (Migration 0010)

Migration `0010_sandboxes` adds PostgreSQL cloud tenancy tables for remote workstations, sandbox hosts, mux sessions, and encrypted org vault secrets (all guarded by `assertCloudDialect()` and org-scoped RLS policies).

```mermaid
erDiagram
  organizations ||--o{ workstation_configs : "configures"
  organizations ||--o{ sandboxes : "owns"
  users ||--o{ sandboxes : "assigned"
  sandboxes ||--o{ sandbox_sessions : "hosts"
  organizations ||--o{ org_vault_secrets : "stores"
```

| Table | Purpose | Key columns |
| --- | --- | --- |
| `workstation_configs` | Declarative org (or future workspace) tool and secret-ref config | `organization_id`, `workspace_id`, `mise_toml`, `fnox_toml`, `sha256` |
| `sandboxes` | Persistent user-scoped remote sandbox host metadata and SSH transport info | `organization_id`, `user_id`, `provider_kind`, `external_id`, `instance_name`, `status`, `ssh_host`, `ssh_port`, `ssh_user`, `host_public_key`, `mise_config_sha256` |
| `sandbox_sessions` | Active and completed `herdr`/`tmux` sessions attached to a sandbox | `sandbox_id`, `organization_id`, `workspace_id`, `user_id`, `mux_backend`, `mux_session_name`, `flow_run_id`, `status` |
| `org_vault_secrets` | Write-only AES-256-GCM encrypted organization secrets (plaintext never returned) | `organization_id`, `key`, `ciphertext`, `kms_key_ref` |

- `users` also gains `preferred_mux_backend` (`herdr` or `tmux`, default `herdr`).
- `libs/difflab-db/src/queries/sandboxes.ts` (`createSandboxQueries`) owns all CRUD operations and parses every row through `WorkstationConfigModel`, `SandboxModel`, `SandboxSessionModel`, and `OrgVaultSecretModel`.
