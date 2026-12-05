# Solution Architecture: Organization, Team, and Workspace Taxonomy

- **Status:** proposed
- **Deciders:** Siddharth Kapoor
- **Date:** 2026-12-04

## Context

Difflab is moving from `workspaces (cloud tenant) -> projects (repo container)` to **Organization -> Team / Workspace -> Repositories, Docs, Wikis, Plans, Reviews, Flows**, reserving **Project** for future Linear-style task management. This document separates the **target solution architecture** (DB, Web/Auth, CLI/Config) from the **migration plan** (database upgrades, existing CLI/checkout migration, and local-to-cloud crossover).

## Architectural Requirements

- **Organization** is the top-level tenant, SSO, and PostgreSQL RLS boundary (`difflab.organization_id`). Every cloud sign-up claims a globally unique lowercase handle (`slug`) and display name.
- **Team** groups people (and future `Agent` principals) inside an organization. Every organization gets an automatic org-level default team (`is_default = true`) on creation and can add custom teams.
- **Workspace** replaces `projects` as the shared grouping unit for Git repositories (`git_remotes`), docs, wikis, plans, reviews, and flow runs.
- **Zero-ceremony local mode:** Local-only users (`DIFFLAB_MODE=local`) never sign in, never define an org or team, and never see org, team, or onboarding UI.
- **Lossless local-to-cloud crossover:** Local users who later sign into a cloud or self-hosted organization promote their existing local workspaces and Git remote links without losing local files or rewriting repo checkouts.
- **Seamless client upgrade:** Existing `v0.13.0` (`difflab.sqlite`) and `v0.17.0` (`local.sqlite`, `difflab.yaml` v1, `~/.difflab/projects/`) clients upgrade cleanly over a one-release transition window (`DIFF-333`).

## Solution Architecture

### 1. Domain Model and Dual-Dialect Database (`libs/difflab-db`)

```mermaid
erDiagram
  organizations ||--o{ organization_members : "has (cloud)"
  users ||--o{ organization_members : "joins (cloud)"
  organizations ||--o{ teams : "owns (cloud)"
  teams ||--o{ team_members : "has (cloud)"
  users ||--o{ team_members : "joins (cloud)"
  organizations ||--o{ workspaces : "scopes ('local' on SQLite)"
  workspaces ||--o{ git_remotes : "owns (shared)"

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

- **Shared vs. cloud-only tables:** `workspaces` and `git_remotes` exist on both SQLite (`organization_id = 'local'`) and PostgreSQL. `organizations`, `organization_members`, `teams`, `team_members`, and `users` exist only on PostgreSQL.
- **Transactional org creation:** `db.organizations.createOrganization(slug, name, ownerUserId)` atomically creates the organization, adds the owner to `organization_members`, creates the org-level default team (`slug: 'default'`, `is_default: true`, enforced by partial unique index), and enrolls the owner in `team_members`.
- **PostgreSQL RLS:** All tenant-scoped tables (`workspaces`, `git_remotes`, `organization_members`, `teams`, `team_members`) enforce `organization_id = current_setting('difflab.organization_id', true)`.

### 2. Runtime Modes: Local-Only vs. Cloud / Self-Hosted (`apps/difflab-web`, `libs/ui`)

```mermaid
flowchart TD
  Dev["Developer / Coding Agent"] --> CLI["difflab-cli + stdio MCP"]

  subgraph AlwaysLocal["Always Local on Disk (Both Local and Cloud Modes)"]
    LocalOps["Local-only ops: setup, templates, scaffold, log_append, mcp setup, .difflab symlinks"]
    Disk["Org-agnostic local files: difflab.yaml (v2) + ~/.difflab/workspaces/KEY/slug"]
    LocalOps --> Disk
  end

  CLI -->|"always offline"| LocalOps

  subgraph Local["Local Mode (DIFFLAB_MODE=local)"]
    WebL["difflab server up (127.0.0.1, loopback bypass)"]
    SQLite["$DIFFLAB_HOME/local.sqlite (organization_id = 'local')"]
    UIL["Web UI: Workspaces only (org/team/onboarding UI hidden)"]
    WebL --> SQLite
    WebL --> UIL
  end

  subgraph Cloud["Hosted SaaS or Self-Hosted (PostgreSQL)"]
    Browser["Browser User"] -->|"OIDC + JWE session cookie"| WebC["apps/difflab-web (/api/* 0.18.0)"]
    WebC --> Onboard{"User has org?"}
    Onboard -->|"no"| Claim["/onboarding: claim unique org handle -> create org + default team"]
    Onboard -->|"yes"| UIC["Web UI: Org/Team switcher + Workspaces"]
    Claim --> PG["PostgreSQL (org_id RLS)"]
    WebC --> PG
  end

  CLI -->|"DIFFLAB_MODE=local (workspace state)"| SQLite
  CLI -->|"remote API: Bearer token + x-difflab-org"| WebC
  Dev -->|"local browser"| WebL
```

- **Zero-ceremony local UI:** Loopback sessions resolve `organizationId: 'local'`, never redirect to `/onboarding`, and omit organization/team selectors and org badges in `apps/difflab-web` and `libs/ui` (`AuthCard`).
- **Cloud onboarding:** First OIDC sign-in upserts `users` (keyed by OIDC `sub` / normalized email). Users with no organization are routed to `/onboarding` to claim a unique org handle (`POST /api/organizations`).
- **Org-agnostic local disk layout:** `difflab.yaml` (`schemaVersion: 2`) stores only `workspace.id`, and local artifacts live at `~/.difflab/workspaces/KEY/repo-slug`. Neither encodes an organization ID.

### 3. CLI Command Interface and Components (`apps/difflab-cli`)

```mermaid
flowchart TD
  subgraph Clients["1. Clients"]
    Dev["Developer"]
    Agent["Coding Agent"]
  end

  subgraph Commands["2. Command Layer (src/cli.ts, src/mcp/server.ts)"]
    CmdWs["[A] difflab workspace list"]
    CmdMig["[A] difflab migrate [--check] [--push]"]
    McpWs["[A] MCP workspace_context"]
    CmdInit["[M] difflab init (writes v2)"]
    CmdSetup["[M] difflab setup (legacy checks)"]
    CmdProj["[Deprecated] difflab project add|list"]
    McpProj["[Deprecated] MCP project_context"]
    CmdKeep["[Unchanged] templates, mcp, server up, log_append"]
  end

  subgraph Modules["3. Internal Modules (apps/difflab-cli/src/)"]
    ModMig["[A] commands/migrate.ts"]
    ModWs["[R] workspaces/ (from projects/)"]
    ModCtx["[M] context.ts (WorkspaceBackend)"]
    ModSetup["[M] setup/"]
    ModKeep["[Unchanged] templates/, logs/, mcp/, commands/server.ts"]
  end

  subgraph Deps["4. Dependencies and Targets"]
    FS["[M] Filesystem: difflab.yaml v2 + ~/.difflab/workspaces/"]
    DB["[M] libs/difflab-db (local.sqlite auto-migrate)"]
    API["[M] libs/difflab-client-ts (/api/workspaces* + x-difflab-org)"]
  end

  Dev --> CmdWs
  Dev --> CmdMig
  Dev --> CmdInit
  Dev --> CmdSetup
  Dev --> CmdProj
  Dev --> CmdKeep
  Agent --> McpWs
  Agent --> McpProj
  Agent --> CmdKeep

  CmdWs --> ModCtx
  CmdProj -.->|"alias"| CmdWs
  CmdMig --> ModMig
  CmdInit --> ModWs
  CmdInit --> ModCtx
  CmdSetup --> ModSetup
  McpWs --> ModWs
  McpWs --> ModCtx
  McpProj -.->|"alias"| McpWs
  CmdKeep --> ModKeep

  ModWs --> FS
  ModSetup --> FS
  ModKeep --> FS
  ModMig --> FS
  ModMig --> DB
  ModMig -->|"--push"| API
  ModCtx -->|"DIFFLAB_MODE=local"| DB
  ModCtx -->|"remote API"| API

  classDef added fill:#e6f4ea,stroke:#1e8e3e,color:#137333
  classDef modified fill:#e8f0fe,stroke:#1a73e8,color:#174ea6
  classDef renamed fill:#fef7e0,stroke:#f9ab00,color:#b06000
  classDef deprecated fill:#fce8e6,stroke:#d93025,color:#a50e0e,stroke-dasharray: 4 2
  classDef unchanged fill:#f1f3f4,stroke:#80868b,color:#5f6368

  class CmdWs,CmdMig,McpWs,ModMig added
  class CmdInit,CmdSetup,ModCtx,ModSetup,FS,DB,API modified
  class ModWs renamed
  class CmdProj,McpProj deprecated
  class CmdKeep,ModKeep unchanged
```

| Change | Surface | Command / Tool | What Changes Internally |
| :-- | :-- | :-- | :-- |
| **Added** | CLI | `difflab workspace list` | Read-only list via `WorkspaceBackend.listWorkspaces` -> `GET /api/workspaces` (`x-difflab-org`) or `local.sqlite` (`workspaces`). Workspace creation stays API / Web UI only (`POST /api/workspaces`, including local `difflab server up`) so coding agents cannot create workspaces willy-nilly. |
| **Added** | CLI | `difflab migrate [--check] [--push]` | New `commands/migrate.ts`: checks/runs `$DIFFLAB_HOME` upgrade, rewrites `difflab.yaml` `v1 -> v2`, and (`--push`) upserts `local.sqlite` workspaces into remote org. |
| **Added** | MCP | `workspace_context({ cwd })` | Replaces `projects/tools.ts` with `workspaces/tools.ts`; read-only, returns `{ workspace: { id, name }, repository, relatedRepositories, root }`. |
| **Updated** | CLI | `difflab init <WORKSPACE_KEY>` | Links an existing workspace only (never creates one); writes `difflab.yaml` `schemaVersion: 2` (`workspace.id`) and symlinks `.difflab -> ~/.difflab/workspaces/KEY/slug`. |
| **Updated** | CLI | `difflab setup` | Adds legacy taxonomy readiness check (`difflab.yaml` v1, `~/.difflab/projects`, `DIFFLAB_WORKSPACE`). |
| **Deprecated** _(removed in `DIFF-333`)_ | CLI | `difflab project list`, `difflab project add` | `project list` aliases `workspace list`; `project add` stays only as a temporary backward-compatibility alias with a `stderr` notice (new workspace creation moves to API / Web UI). |
| **Deprecated** _(removed in `DIFF-333`)_ | MCP | `project_context({ cwd })` | Thin alias forwarding to `workspace_context` returning the legacy `{ project, ... }` shape for one cycle. |
| **Removed** | _(none in `DIFF-228`)_ | — | No CLI commands or MCP tools are removed until `DIFF-333`. |

Unchanged local-only commands (`difflab templates`, `difflab mcp`, `difflab server up`, MCP `template_list`, `scaffold`, `log_append`) keep their existing interfaces; `server up` embeds the updated `difflab-web` build.

## Migration Plan

### 1. Operational Rollout Sequence (Staggered Deploy)

```mermaid
flowchart TD
  subgraph S1["Stage 1: Cloud DB + Dual-Version Server (DIFF-228)"]
    S1A["1. Snapshot Neon/PG DB"] --> S1B["2. Run migrations 0003..0005"]
    S1B --> S1C["3. Cut over difflab-web serving 0.18.0 + deprecated 2026-11-01"]
    S1C --> S1D["Safe state: existing v0.13-v0.17 CLIs keep working via /api/projects*"]
  end

  subgraph S2["Stage 2: CLI Upgrade + Local Rollout (DIFF-228)"]
    S2A["1. Publish @difflab/difflab-cli (targets 0.18.0)"] --> S2B["2. Bump DIFFLAB_LATEST_CLIENT_VERSION on web"]
    S2B --> S2C["3. Upgraded CLIs auto-migrate local.sqlite + ~/.difflab/workspaces/"]
    S2C --> S2D["4. Repos upgrade difflab.yaml v1->v2 lazily via difflab migrate or doctor --fix"]
  end

  subgraph S3["Stage 3: Remove Temporary Old-Name Aliases (DIFF-333)"]
    S3A["Gate: active CLIs upgraded past Stage 2"] --> S3B["1. Bump DIFFLAB_MIN_CLIENT_VERSION (older CLIs get 426)"]
    S3B --> S3C["2. Delete /api/projects*, 2026-11-01, DIFFLAB_WORKSPACE, v1 manifest, compat symlink"]
  end

  S1D --> S2A
  S2D --> S3A
```

- **Stage 1 -> Stage 2 gate:** Server must serve `0.18.0` before publishing the new CLI so upgraded CLIs never hit an older server.
- **Stage 2 -> Stage 3 gate:** Wait until active CLIs have upgraded before raising `DIFFLAB_MIN_CLIENT_VERSION` and removing old-name aliases in `DIFF-333`.

### 2. Data Migration Matrix (Schema + Data)

| Data Store | What Moves or Backfills | Safety & Rollback Guarantee |
| :-- | :-- | :-- |
| **PostgreSQL cloud (`0003_orgs_and_teams`)** | Renames `workspaces -> organizations` and `workspace_members -> organization_members` in place (zero row loss). Backfills one default team (`slug = 'default'`, `is_default = true`) per existing organization and copies all existing `organization_members` into `team_members`. | Runs inside PostgreSQL transactional DDL; `down()` reverses renames and drops new team tables. Take a Neon branch/snapshot before production apply. |
| **PostgreSQL & SQLite (`0004_projects_to_workspaces`)** | Renames `projects -> workspaces` and renames `git_remotes` columns (`workspace_id -> organization_id`, `project_id -> workspace_id`, `project_key -> workspace_key`) in place, preserving every project and Git remote row. | `ALTER TABLE ... RENAME` / `RENAME COLUMN` mutates metadata in place without dropping rows; `openLocalDatabase()` auto-applies `0004` on existing `local.sqlite`. |
| **Legacy `v0.13.0` SQLite (`difflab.sqlite`)** | On first `local.sqlite` creation, `legacy-seed.ts` reads `difflab.sqlite` read-only and copies all `v0.13.0` projects and Git remotes into `workspaces` + `git_remotes` under `organization_id = 'local'`. | `difflab.sqlite` is never modified so older `v0.13.0` binaries keep working side by side. |
| **Local filesystem (`~/.difflab/`)** | Moves `~/.difflab/projects/` (all plans, reviews, explorations, flows, logs) to `~/.difflab/workspaces/` and creates a relative symlink `~/.difflab/projects -> workspaces`. | Atomic directory rename on the same filesystem; compatibility symlink keeps every unmigrated worktree `.difflab` symlink resolving immediately. |
| **Repo manifest (`difflab.yaml`)** | `difflab migrate` / `difflab doctor --fix` rewrites `schemaVersion: 1` (`project.id`) to `schemaVersion: 2` (`workspace.id`) and repoints `.difflab` to `~/.difflab/workspaces/KEY/slug`. | `readRepoConfig()` dual-reads `v1` and `v2`, so checkouts never break before running `difflab migrate`. |
| **Local -> Cloud (`difflab migrate --push`)** | Reads `workspaces` and `git_remotes` from `local.sqlite` (`organization_id = 'local'`) and idempotently upserts them into the target cloud org over `/api/workspaces*`. | Read-only against `local.sqlite`; deletes zero local files and reports any key or remote URL conflicts without aborting partial imports. |

### 3. Database Migration Order (`0001`–`0005`)

```mermaid
flowchart LR
  M1["0001_initial (shared): projects, git_remotes"] --> M2["0002_cloud_tenancy (cloud): old workspaces, users, members, RLS"]
  M2 --> M3["0003_orgs_and_teams (cloud): rename to organizations, add teams + backfill default team"]
  M3 --> M4["0004_projects_to_workspaces (shared): rename projects to workspaces + git_remotes cols"]
  M4 --> M5["0005_org_rls (cloud): enable difflab.organization_id RLS on all scoped tables"]
  M1 -.->|"SQLite runs shared migrations only"| M4
```

- **PostgreSQL collision avoidance:** `0003_orgs_and_teams` (`cloud`) runs before `0004_projects_to_workspaces` (`shared`) so PostgreSQL renames its existing `workspaces` tenant table to `organizations` before `0004` renames `projects -> workspaces` on both dialects.
- **Existing SQLite auto-migration:** `DifflabDb.open({ mode: 'local' })` automatically applies pending `shared` migrations (`0004`) when opening an existing `local.sqlite` rather than failing `assertSchemaReady`.
- **Legacy `v0.13.0` seeding:** When `local.sqlite` is first created beside an untouched `difflab.sqlite`, `legacy-seed.ts` imports `v0.13.0` projects into `workspaces` under `organization_id = 'local'` without modifying `difflab.sqlite`.

### 4. Existing CLI and Repo Checkout Upgrade (`v0.13.0`–`v0.17.0`)

```mermaid
flowchart TD
  Run["Any upgraded difflab CLI or MCP/skill call"] --> AutoGlobal["Auto in-process (Global $DIFFLAB_HOME): migrate local.sqlite + move projects/ to workspaces/ + compat symlink"]
  AutoGlobal --> AutoRepo["Auto in-process (Repo untracked): repoint .difflab symlink to ~/.difflab/workspaces/KEY/slug"]
  AutoRepo --> ReadManifest["readRepoConfig(): dual-read difflab.yaml v1 (project.id) or v2 (workspace.id)"]
  ReadManifest -->|"v1 manifest"| AtomicUpgrade["Atomic temp-file + rename upgrade to v2"]
  AtomicUpgrade -->|"write succeeds"| Done["Workspace context ready"]
  AtomicUpgrade -->|"write fails (e.g. read-only)"| FallbackWarn["Keep original intact + warn: run difflab migrate or /difflab-doctor --fix"]
  ReadManifest -->|"v2 manifest"| Done
```

- **Safe automatic upgrade boundary:** Machine-local state (`local.sqlite`, `~/.difflab/projects -> workspaces`, and `.difflab` symlinks) and valid `difflab.yaml` `v1` manifests upgrade **automatically in-process** using atomic temp-file + rename writes so failures never corrupt existing files. If automatic `difflab.yaml` upgrade fails (for example on a read-only directory), the original file stays intact and Difflab warns the user to run `difflab migrate` or `/difflab-doctor --fix`. `difflab migrate --check` stays strictly read-only (`autoMigrate: false`).
- **One-release transition aliases:** During the transition release, the server keeps API `2026-11-01` (`/api/projects*` and `x-difflab-workspace` with HTTP `deprecation` headers), config keeps `DIFFLAB_WORKSPACE` and `difflab.yaml` `v1` dual-read, and CLI/MCP keep `difflab project add|list` and `project_context` with `stderr` deprecation hints.
- **`difflab migrate` CLI command (global `$DIFFLAB_HOME` + optional current repo):**

| Command | Scope | Trigger | Behavior |
| :-- | :-- | :-- | :-- |
| _(any CLI / MCP call)_ | Global + repo | Automatic in-process | Auto-applies `0004` on `local.sqlite`, moves `~/.difflab/projects` -> `~/.difflab/workspaces` with relative compat symlink, repoints `.difflab` symlink, and atomically upgrades valid `difflab.yaml` `v1` -> `v2` (warning with repair guidance on failure). |
| `difflab migrate --check` | Global + current repo | Explicit (read-only) | Reports pending `local.sqlite` migrations, `~/.difflab/projects` status, `difflab.yaml` `v1`, legacy `.difflab` symlink targets, and `DIFFLAB_WORKSPACE` without modifying disk. |
| `difflab migrate` | Global + current repo | Explicit | Runs any pending global `$DIFFLAB_HOME` upgrades, upgrades `difflab.yaml` `v1` -> `v2`, and repoints `.difflab`. Leaves plan/review/flow files untouched. |
| `difflab migrate --push [--map LOCAL=REMOTE]` | Global (`$DIFFLAB_HOME`) | Explicit | Preflights remote workspaces and blocks the push with zero remote mutations if any local workspace key conflicts with an existing remote repo owner. Resolves via `--map LOCAL=REMOTE` (merging `~/.difflab/workspaces/LOCAL/<slug>` -> `REMOTE/<slug>`, updating `difflab.yaml`/`.difflab`) or pushing to a personal org (`DIFFLAB_ORG=<personal-org>`). Local data is preserved. |

`skills/difflab-doctor` runs `difflab migrate --check` during `doctor` and runs `difflab migrate` during `doctor --fix`.

### 5. Local-Only to Cloud / Self-Hosted Crossover

```mermaid
sequenceDiagram
  participant Dev as "Local-Only Developer"
  participant CLI as "difflab-cli (difflab migrate --push)"
  participant SQLite as "local.sqlite (org='local')"
  participant Web as "apps/difflab-web (Cloud / Self-Hosted)"
  participant PG as "PostgreSQL (target org)"

  Dev->>Web: Sign in via OIDC and claim unique org handle on /onboarding
  Web->>PG: Create organization + owner membership + default team
  Dev->>CLI: Configure DIFFLAB_API_URL, DIFFLAB_API_TOKEN, DIFFLAB_ORG and run difflab migrate --push
  CLI->>SQLite: Read local workspaces and git_remotes (read-only, never deleted)
  loop For each local workspace and remote
    CLI->>Web: POST /api/workspaces + POST /api/workspaces/:key/repositories (x-difflab-org)
    Web->>PG: Idempotent upsert under target organization_id
    PG-->>Web: 200/201 Workspace & GitRemote (or report key/URL conflict)
  end
  Web-->>CLI: Summary of imported, already-present, and conflicting items
  Note over Dev,CLI: Existing difflab.yaml and ~/.difflab/workspaces/KEY/slug keep working unchanged
```

- Because `difflab.yaml` and `~/.difflab/workspaces/KEY/repo-slug` are org-agnostic, promoting a local setup to a signed-in cloud or self-hosted organization requires zero repo manifest rewrites, zero symlink changes, and deletes zero local files.

### 6. Temporary Backward-Compatibility Aliases and Removal (`DIFF-333`)

Each temporary alias accepts an old `project` / `workspace` name and forwards it to the new `workspace` / `organization` code so existing users and repos do not break between Stage 1 and Stage 3:

| Old Name Kept Temporarily | Who / What It Protects | What Would Break Without It |
| :-- | :-- | :-- |
| `/api/projects*` + API `2026-11-01` + `x-difflab-workspace` header | Unupgraded remote CLIs (`v0.17.0`) calling the upgraded cloud/self-hosted server | Every remote CLI fails with `404` / `400` the instant Stage 1 deploys, forcing an immediate hard upgrade. |
| `DIFFLAB_WORKSPACE` env fallback | Existing shell profiles, CI workflows, and `.env` files | Remote CLI and CI scripts fail auth until every developer and pipeline renames the env var to `DIFFLAB_ORG`. |
| `difflab.yaml` `schemaVersion: 1` (`project.id`) dual-read | Existing Git repositories and branches that have not run `difflab migrate` yet | Switching branches or opening another repo fails with `InvalidRepoConfig` until every repo commits a `v2` manifest. |
| `~/.difflab/projects -> workspaces` symlink | Existing worktrees and repos whose `.difflab` symlink still points to `~/.difflab/projects/KEY/slug` | Moving `~/.difflab/projects` immediately dangles `.difflab` symlinks in every other checkout on the machine. |
| `difflab project add | list`+ MCP`project_context` | Existing agent skills, prompts, and developer muscle memory during rollout | Older installed skills and agent sessions fail tool/command lookups mid-upgrade until skills and MCP clients reload. |

After existing `v0.13.0`–`v0.17.0` users have had one release cycle to upgrade via `difflab migrate` / `difflab doctor --fix`, [DIFF-333](https://linear.app/cloudvoyant/issue/DIFF-333/retire-deprecated-projects-taxonomy-aliases-and-v1-compatibility-shims) bumps `DIFFLAB_MIN_CLIENT_VERSION` and deletes all five temporary aliases above along with remaining legacy `Project*` DB error/type aliases.

## Surface-by-Surface Target Contracts

| Package / Layer | Target Contract | Local Mode Behavior |
| :-- | :-- | :-- |
| `libs/difflab-db` | `organizations`, `organization_members`, `teams`, `team_members`, `users` (cloud); `workspaces`, `git_remotes` (shared); `ActorContext.organizationId` | Shared tables only (`organizationId = 'local'`) |
| `libs/difflab-config` | `DIFFLAB_ORG`, `paths.workspaces`, `difflab.yaml` `schemaVersion: 2` (`workspace.id`) | `DIFFLAB_ORG` unset; org-agnostic manifest and paths |
| `apps/difflab-web` & `libs/ui` | API `0.18.0`, `x-difflab-org`, `/api/organizations*`, `/api/organizations/:slug/teams*`, `/api/workspaces*`, `/onboarding` | Loopback bypass (`organizationId: 'local'`), no `/onboarding`, org/team UI hidden |
| `libs/difflab-client-ts` | Generated OpenAPI types for `0.18.0`, `x-difflab-org` header | Loopback URL validation unchanged |
| `apps/difflab-cli` & `skills/` | `difflab workspace list`, `difflab init`, `difflab migrate [--check] [--push]`, MCP `workspace_context`, updated `difflab-doctor` (workspace creation is API / Web UI only) | Direct `local.sqlite` + `~/.difflab/workspaces/`; no auth or org required |

## Follow-Ups

- **Web app onboarding and org/team UI:** `DIFF-228` ships the `/api/organizations*`, `/api/organizations/:slug/teams*`, and `/api/workspaces*` endpoints plus auth/session plumbing; building the `/onboarding` web page and org/team switcher UI in `apps/difflab-web` is deferred to a dedicated web UI follow-up.
- **First-class agent identities (`DIFF-334`):** Add `agents` alongside `users` under `Organization -> Team`, extending `ActorContext` and plan/code review comments with model provider, specific model ID/version, and harness metadata.

## References

- Core concepts PRD: [../../prd/0001-core-concepts/README.md](../../prd/0001-core-concepts/README.md)
- System, DB, and Auth architecture: [../../docs/architecture/index.md](../../docs/architecture/index.md), [../../docs/architecture/difflab-db/index.md](../../docs/architecture/difflab-db/index.md), [../../docs/architecture/auth/index.md](../../docs/architecture/auth/index.md)
- Implementation issue: [DIFF-228](https://linear.app/cloudvoyant/issue/DIFF-228/db-modeling-and-foundations-orgs-teams-projects-etc)
- Follow-up alias retirement: [DIFF-333](https://linear.app/cloudvoyant/issue/DIFF-333/retire-deprecated-projects-taxonomy-aliases-and-v1-compatibility-shims)
- Follow-up first-class agent identities: [DIFF-334](https://linear.app/cloudvoyant/issue/DIFF-334/add-first-class-agent-identities-alongside-users-in-difflab-domain)
