# Difflab CLI: software architecture

## Overview

`apps/difflab-cli` is the local developer binary (`difflab`) and stdio MCP (Model Context Protocol, a tool bridge for coding agents) server. It runs on a developer machine and serves two callers: humans in a terminal and coding agents over stdio. The CLI owns machine-local operations (templates, repository symlinks, progress logs, agent registration, environment checks, and local taxonomy migrations) and routes shared workspace state (workspaces and Git repository links) either to an organization-scoped remote `apps/difflab-web` `/api/*` HTTP endpoint or to local SQLite (`DIFFLAB_MODE=local`). Workspace creation (`POST /api/workspaces`) is restricted to the HTTP API and web UI so coding agents cannot create workspaces from the CLI. Hosting a multi-tenant web UI, managing PostgreSQL connections directly, and running a persistent background API daemon are out of scope.

## Requirement

### Functional

- Developers and coding agents can run machine-local workflows (`setup`, `templates`, `scaffold`, `log_append`, `mcp setup`, and repository `.difflab` symlinks) with no network connection or remote server.
- For workspace-backed operations (`workspace list`, `init`, `workspace_context`), the CLI targets the remote Difflab API scoped by `DIFFLAB_ORG` (falling back to deprecated `DIFFLAB_WORKSPACE`) unless the user overrides `DIFFLAB_API_URL` or selects direct offline SQLite mode (`DIFFLAB_MODE=local`).
- Machine-local state (`local.sqlite` shared migrations, `~/.difflab/projects -> ~/.difflab/workspaces` with a relative compatibility symlink, `.difflab` symlinks, and valid `difflab.yaml` `schemaVersion: 1 -> 2`) upgrades automatically in-process using atomic writes; if upgrading `difflab.yaml` fails, the original file stays intact and the CLI warns the user to run `difflab migrate` or `/difflab-doctor --fix`.
- Explicit `difflab migrate [--check] [--push] [--map <LOCAL>=<REMOTE>]` diagnoses pending upgrades without mutating disk (`--check`), applies local upgrades, or promotes local SQLite workspaces and Git remotes into a signed-in remote organization—blocking org push on workspace-key mismatches until resolved via `--map` remap or a personal-org push (`DIFFLAB_ORG=<personal-org>`).
- Developers can run `difflab server up` to launch the embedded `apps/difflab-web` server with no auth on loopback (`127.0.0.1`) and `$DIFFLAB_HOME/local.sqlite` by default, and enable `token` or `oidc` auth and PostgreSQL automatically when the corresponding environment variables are configured.
- Remote CLI callers fail fast with an explicit upgrade message when the target server rejects their client version with `426 Upgrade Required`, and receive non-blocking update notices on `stderr` when a newer CLI exists.

### Non-Functional

- Local CLI commands and stdio MCP tool calls complete in milliseconds without spawning or managing a background API daemon.
- Remote transport stays isolated behind `src/context.ts` (`WorkspaceBackend`) and `libs/difflab-client-ts`.
- Connected remote mode never creates or reads `$DIFFLAB_HOME/local.sqlite` (except explicit `difflab migrate --push`), keeping PostgreSQL as the single source of truth.
- Repository store mutations (`difflab.yaml`, `.difflab` symlinks, `.git/info/exclude`) fail safely before changing disk state when paths conflict.

## Design

### Components and Responsibilities

```mermaid
flowchart TD
  subgraph Callers["1. Callers"]
    Dev["Developer"]
    Model["Coding Agent / Model"]
  end

  subgraph Entry["2. Entry Surfaces"]
    CLI["CLI (src/cli.ts)"]
    MCP["stdio MCP (src/mcp/server.ts)"]
  end

  Dev --> CLI
  Model --> CLI
  Model --> MCP

  subgraph Commands["3. Commands and MCP Tools"]
    subgraph LocalCmds["Local-Only (Always Offline)"]
      CmdLocal["CLI: setup, templates, mcp, server up, migrate"]
      McpLocal["MCP: template_list, scaffold, log_append"]
    end
    subgraph HybridCmds["Hybrid (Local Disk + Workspace Backend)"]
      CmdHybrid["CLI: init, migrate --push"]
      McpHybrid["MCP: workspace_context (+ deprecated project_context)"]
    end
    subgraph BackendCmds["Workspace-Backed (Remote API or Local SQLite)"]
      CmdBackend["CLI: workspace list (+ deprecated project list|add)"]
    end
  end

  CLI --> CmdLocal
  CLI --> CmdHybrid
  CLI --> CmdBackend
  MCP --> McpLocal
  MCP --> McpHybrid

  subgraph Modules["4. Internal Modules (apps/difflab-cli/src/)"]
    ModSetup["setup/"]
    ModTpl["templates/"]
    ModLogs["logs/"]
    ModMcp["mcp/ + agents/"]
    ModTools["tools.ts (defineTool)"]
    ModServer["commands/server.ts (embedded difflab-web)"]
    ModMigrate["commands/migrate.ts (--check, local, --push)"]
    ModWs["workspaces/ (repo-store.ts, tools.ts)"]
    ModCtx["context.ts (WorkspaceBackend seam)"]
  end

  CmdLocal --> ModSetup
  CmdLocal --> ModTpl
  CmdLocal --> ModMcp
  CmdLocal --> ModServer
  CmdLocal --> ModMigrate
  McpLocal --> ModTools
  ModTools --> ModTpl
  ModTools --> ModLogs
  ModTools --> ModWs
  CmdHybrid --> ModWs
  CmdHybrid --> ModCtx
  CmdHybrid --> ModMigrate
  McpHybrid --> ModWs
  McpHybrid --> ModCtx
  CmdBackend --> ModCtx

  subgraph Targets["5. Storage and Runtime Targets"]
    Disk["Local Filesystem ($DIFFLAB_HOME/workspaces, .difflab/, logs.jsonl)"]
    SQLite["libs/difflab-db -> local.sqlite (DIFFLAB_MODE=local)"]
    WebAPI["libs/difflab-client-ts (openapi-fetch) -> apps/difflab-web /api/*"]
  end

  ModSetup --> Disk
  ModTpl --> Disk
  ModLogs --> Disk
  ModMcp --> Disk
  ModWs --> Disk
  ModMigrate --> Disk
  ModMigrate --> SQLite
  ModMigrate --> WebAPI
  ModServer -->|"default: no auth on 127.0.0.1"| SQLite
  ModServer -->|"when auth/DB env vars set"| WebAPI
  ModCtx -->|"DIFFLAB_MODE=local"| SQLite
  ModCtx -->|"default remote API or DIFFLAB_API_URL override"| WebAPI
```

- `src/index.ts` configures wide-event logging via `utils/logx`, injects `PREMISE_PACKAGE_VERSION`, and invokes `createProgram`.
- `src/cli.ts` defines the Commander command tree (`setup`, `workspace list`, `init`, `migrate [--check] [--push]`, `mcp serve`, `mcp setup`, `templates list`, `templates scaffold`, `server up`, plus temporary deprecated `project list|add` aliases tracked for removal in `DIFF-333`) and translates backend errors into exit code `1`.
- `src/mcp/server.ts` exposes the stdio MCP server by registering `workspaceTools` (`workspace_context` and deprecated `project_context`), `templateTools`, and `logTools` over the same internal modules. MCP is a transport adapter, not a separate service.
- `src/context.ts` owns the `WorkspaceBackend` seam (`withWorkspaceBackend`, `readWorkspaceContext`, `getWorkspaceContext`). It triggers automatic in-process global store migration (`projects/ -> workspaces/`) and switches between the remote API (`DIFFLAB_API_URL` + `DIFFLAB_ORG`) and direct local SQLite (`DIFFLAB_MODE=local`).
- `src/workspaces/repo-store.ts` manages local repository wiring (`preflightRepoStore`, `ensureRepoStore`, `checkRepoStore`, `ensureWorkspaceStoreMigrated`, `repointLegacyRepoSymlink`) for `.difflab` symlinks and `.git/info/exclude`.
- `src/commands/migrate.ts` implements `difflab migrate [--check] [--push]` for diagnosing legacy taxonomy state, upgrading Git-tracked `difflab.yaml` from `v1` to `v2`, and promoting `local.sqlite` workspaces into a signed-in remote organization.
- `src/templates/tools.ts` exposes the MCP `template_list` and `scaffold` tools backed by `TemplateService` from `libs/difflab-templates` (`difflab-templates/service`), which owns bundled template unpacking into `$DIFFLAB_HOME/templates/` and non-overwriting file scaffolding.
- `src/logs/` appends locally timestamped lines to `logs.txt` inside an existing plan or review directory.
- `src/setup/` runs non-mutating readiness checks for `git`, `bun`, `npx`, `gh`/`glab`, templates, the unified five preference hooks (`on-request-worktree`, `on-release-worktree`, `on-remote-delegation`, `on-batch-create`, `on-batch-go`) and two optional event hooks (`on-merge`, `on-batch-complete`), detected native harness usage hooks, and pending taxonomy migrations; `difflab setup --install --hooks` renders canonical frontmatter `HOOK.md` files without overwriting existing customized hooks unless `--force` is passed.
- `src/commands/doctor.ts` implements `difflab doctor [--fix] [--json]` to inspect machine readiness and idempotently unpack missing templates and install/upgrade native per-harness usage hooks (strictly fail-open).
- `src/agents/` registers the `difflab mcp serve` command in local coding agent configuration files; `src/services/harness-hooks.ts` configures `libs/diffagent-agent-gateway` (`HarnessHookManager`) with Difflab's hook target to inspect and install native per-harness usage hooks (`agy`, `claude-code`, `codex`, `cursor`, `opencode`, `pi`).
- `src/services/metrics-hook.ts` implements fail-open `difflab metrics hook --harness <name>` ingestion, delegating payload and JSONL transcript parsing to `libs/diffagent-agent-gateway` and persisting priced per-model rows into `local.sqlite` (`flow_run_model_usage` and `flow_runs`).
- `src/commands/server.ts` implements `difflab server up`: it launches the embedded `dist/web/index.js` server on loopback (`127.0.0.1`) with auth disabled and `$DIFFLAB_HOME/local.sqlite` by default, and enables `token` or `oidc` auth and PostgreSQL automatically when the corresponding environment variables are configured.

### Data and Control Flow

#### Backend Selection Across Deployment Models

```mermaid
flowchart TD
  Op["CLI command or MCP tool invocation"] --> Kind{"Needs workspace DB state?"}
  Kind -->|"No (setup, templates, scaffold, log_append, mcp setup)"| LocalOnly["Run locally on disk; zero DB or network access"]
  Kind -->|"Yes (workspace list, init, workspace_context)"| Target{"DIFFLAB_MODE or DIFFLAB_API_URL?"}
  Target -->|"Default (remote API)"| Remote["libs/difflab-client-ts -> default remote Difflab API (x-difflab-org)"]
  Target -->|"DIFFLAB_API_URL set (self-hosted or local server up)"| Override["libs/difflab-client-ts -> overridden DIFFLAB_API_URL"]
  Target -->|"DIFFLAB_MODE=local (offline SQLite)"| LocalDB["libs/difflab-db -> $DIFFLAB_HOME/local.sqlite (WAL)"]
  Remote --> PostInit{"Command is init?"}
  Override --> PostInit
  LocalDB --> PostInit
  PostInit -->|"Yes"| WireRepo["Write difflab.yaml v2, .difflab symlink to workspaces/, and .git/info/exclude"]
  PostInit -->|"No"| Done["Return result to stdout or MCP caller"]
  WireRepo --> Done
```

#### Remote and Self-Hosted HTTP Request Path

```mermaid
sequenceDiagram
  participant Caller as "Human or Coding Agent"
  participant CLI as "apps/difflab-cli (context.ts)"
  participant Client as "libs/difflab-client-ts (openapi-fetch)"
  participant Web as "apps/difflab-web (/api/*)"
  participant DB as "PostgreSQL or local.sqlite"

  Caller->>CLI: Run workspace list, init, migrate --push, or workspace_context
  CLI->>Client: Call /api/workspaces* with apiUrl, clientVersion, and optional token/org
  Client->>Web: HTTP JSON + x-difflab-api-version + x-difflab-client-version + x-difflab-org
  Web->>DB: Run organization-scoped query (RLS on PostgreSQL)
  DB-->>Web: Workspace or Git remote rows
  Web-->>Client: JSON + x-difflab-api-version + x-difflab-latest-client-version
  Client->>Client: Decode JSON (ignoring unknown fields) and emit stderr notice if newer
  Client-->>CLI: Typed OpenAPI response
  CLI-->>Caller: Formatted output or MCP structuredContent
```

By default, workspace-backed CLI commands call the remote Difflab API over HTTPS using `libs/difflab-client-ts` with `x-difflab-org`. Users running a self-hosted instance or a local `difflab server up` process override `DIFFLAB_API_URL` so the CLI targets their server instead.

When `DIFFLAB_MODE=local` is set without `DIFFLAB_API_URL`, `withWorkspaceBackend` opens `$DIFFLAB_HOME/local.sqlite` directly in WAL (write-ahead logging, a mode that lets readers and writers run together) mode, automatically applying pending shared SQLite migrations on genuine existing databases. Running `difflab server up` with default environment variables launches the embedded `apps/difflab-web` server on `127.0.0.1` with auth disabled (`DIFFLAB_AUTH_PROVIDER=local`) against that same `local.sqlite`; setting `DIFFLAB_AUTH_PROVIDER` (`token` or `oidc`), `DIFFLAB_API_TOKEN`, `OIDC_*`, or `DATABASE_URL` activates auth and PostgreSQL automatically.

### Interfaces and Contracts

#### Command and MCP Tool Boundary

| Surface | Command or Tool | Local Filesystem | Workspace State (`local.sqlite` or `/api/*`) | Works Offline Without Remote |
| :-- | :-- | :-- | :-- | :-- |
| CLI | `difflab setup` | Reads tools, templates, preference hooks, detected harness usage hooks, legacy migration status | None | Yes |
| CLI | `difflab doctor [--fix] [--json]` | Inspects machine setup and detected harness hooks; `--fix` unpacks missing templates and installs/upgrades native hooks idempotently | None | Yes |
| CLI | `difflab metrics hook --harness <name>` | Reads stdin JSON and optional harness JSONL transcripts | Writes per-model `flow_run_model_usage` and `flow_runs` totals to `local.sqlite` (fail-open) | Yes |
| CLI | `difflab templates list`, `scaffold` | Reads/writes `$DIFFLAB_HOME/templates/` and target files | None | Yes |
| CLI | `difflab mcp serve`, `mcp setup` | Reads/writes local agent MCP configs | None | Yes |
| CLI | `difflab server up` | Launches embedded `dist/web/index.js` | `local.sqlite` (no auth) by default; honors auth/DB env vars | Yes |
| CLI | `difflab migrate [--check]` | Moves `projects/ -> workspaces/` (+ compat symlink), upgrades `difflab.yaml` v1 -> v2, repoints `.difflab` | Runs pending shared SQLite migrations on `local.sqlite` | Yes |
| CLI | `difflab migrate --push [--map LOCAL=REMOTE]` | Reads `$DIFFLAB_HOME/local.sqlite` (preserves local data; merges local store on `--map`) | Preflights remote workspaces, blocks on key mismatch, and pushes/remaps local workspaces into remote `/api/workspaces` | No |
| CLI | `difflab workspace list` | Auto-migrates untracked global store if needed | Default remote API, `DIFFLAB_API_URL` override, or `local.sqlite` (`DIFFLAB_MODE=local`) | Yes (with `DIFFLAB_MODE=local`) |
| CLI | `difflab init <workspace>` | Writes `difflab.yaml` v2, `.difflab` symlink, `.git/info/exclude`, and fail-open native usage hooks for detected harnesses | Default remote API, `DIFFLAB_API_URL` override, or `local.sqlite` (`DIFFLAB_MODE=local`) | Yes (with `DIFFLAB_MODE=local`) |
| MCP | `template_list`, `scaffold` | Reads/writes `$DIFFLAB_HOME/templates/` and repo files | None | Yes |
| MCP | `log_append` | Appends UTC JSONL inside a physical artifact dir (`logs.jsonl`) | None | Yes |
| MCP | `workspace_context` | Reads `difflab.yaml` (v1/v2), Git origin, `.difflab` symlink | Default remote API, `DIFFLAB_API_URL` override, or `local.sqlite` (`DIFFLAB_MODE=local`) | Yes (with `DIFFLAB_MODE=local`) |

#### Deployment Model Matrix

| Model | CLI Configuration | Server Process | Auth | Database |
| :-- | :-- | :-- | :-- | :-- |
| 1. Hosted Cloud (Default) | Default remote Difflab API (+ token + `DIFFLAB_ORG`) | Vercel (`apps/difflab-web`, `VERCEL=1`) | OIDC (UI) + Bearer token (CLI) | Neon PostgreSQL |
| 2. Self-Hosted / Local Server | `DIFFLAB_API_URL=http://127.0.0.1:<port>` or custom URL | `difflab server up` (embedded `dist/web/`) | Disabled by default on loopback; `token` or `oidc` when env vars set | `$DIFFLAB_HOME/local.sqlite` or `DATABASE_URL` |
| 3. Offline Direct SQLite | `DIFFLAB_MODE=local` (no `DIFFLAB_API_URL`) | None | None | `$DIFFLAB_HOME/local.sqlite` (WAL) |

#### Internal Backend Seam (`apps/difflab-cli/src/context.ts`)

```ts
export type WorkspaceRecord = {
  key: string
  name: string
  repositories: Array<{ id: string; remoteUrl: string; slug: string }>
}

export type WorkspaceBackend = {
  createWorkspace(input: {
    key: string
    name: string
    repositoryUrls: string[]
  }): Promise<WorkspaceRecord>
  listWorkspaces(): Promise<WorkspaceRecord[]>
  getWorkspace(key: string): Promise<WorkspaceRecord | undefined>
  linkRepository(input: { workspaceKey: string; remoteUrl: string }): Promise<void>
}
```

## Implementation

### Local SQLite Concurrency and Migration Guardrails

Connected modes (Model 1 SaaS and Model 2 self-hosted PostgreSQL) keep all database access behind `apps/difflab-web` and PostgreSQL, so the CLI never competes for database locks or schema migrations.

In standalone offline mode (`DIFFLAB_MODE=local`), CLI commands, stdio MCP sessions, and an optional `difflab server up` process share `$DIFFLAB_HOME/local.sqlite`. `libs/difflab-db` sets `PRAGMA journal_mode = WAL`, `PRAGMA foreign_keys = ON`, and `PRAGMA busy_timeout = 5000` so concurrent reads and writes succeed. On open, `openLocalDatabase` verifies `kysely_migration` exists before auto-applying pending shared migrations (`0004_projects_to_workspaces`), so genuine upgrades succeed silently while corrupt or foreign SQLite files still fail fast. `difflab server up` launches the embedded `dist/web/index.js` build bundled inside `@difflab/difflab-cli`, eliminating schema drift between the CLI and local web server.

### One-Release Compatibility Window

Temporary old-name aliases (`difflab project list|add`, MCP `project_context`, `difflab.yaml` `schemaVersion: 1` dual-read, `DIFFLAB_WORKSPACE` fallback, and the relative `~/.difflab/projects -> workspaces` symlink) let existing `v0.13.0`–`v0.17.0` checkouts upgrade without breaking active worktrees. Removal is tracked in `DIFF-333`.

### Future Sync Boundary (Plans, Reviews, and Workflows)

Plans, reviews, and progress logs currently live only as files under `.difflab/` so agents can read and edit them with zero latency and full offline support. When future tickets add remote sync for plans and reviews, local files remain the working copy on disk while a sync adapter calls `libs/difflab-client-ts` `/api/*` endpoints whenever `DIFFLAB_API_URL` is configured. Offline-only workflows continue to work when remote sync is unavailable.

## References

- Solution architecture ADR: [../../adr/0002-org-team-workspace-taxonomy/ADR.md](../../adr/0002-org-team-workspace-taxonomy/ADR.md)
- System architecture overview: [../index.md](../index.md)
- Deployment architecture (SaaS, self-hosted containers, local): [../deployment.md](../deployment.md)
- Dual-dialect database architecture: [../difflab-db/index.md](../difflab-db/index.md)
- Client library architecture: [../difflab-client-ts/index.md](../difflab-client-ts/index.md)
- Configuration architecture: [../difflab-config/index.md](../difflab-config/index.md)
- Coding-agent harness gateway architecture: [../diffagent-agent-gateway/index.md](../diffagent-agent-gateway/index.md)
- CLI entry point and backend seam: [../../../apps/difflab-cli/src/context.ts](../../../apps/difflab-cli/src/context.ts)

## Two-Way Sync and Local Profile Derivation

- Opening a local store automatically derives and persists a normalized Git-profile handle in `local_profile`.
- `difflab login [--url <url>] [--no-open]` and `difflab logout` authenticate via browser-based OIDC handoff (`/cli/login`) and persist stateless CLI session JWTs in `~/.difflab/credentials.json` (`0600`).
- `difflab sync [--org <handle>] [--workspace <key>] [--repo <slug>] [--dry-run] [--prefer local|remote] [--json]` runs non-destructive global two-way sync across `~/.difflab/workspaces/<WORKSPACE>/<repoSlug>` scoped strictly to the authenticated user's own `users/<userUuid>/` subtree (auto-creating missing remote workspaces, never deleting remote artifacts on missing local files, and preserving both sides on per-target concurrent conflicts), exiting `0` with a local-only notice in `local` mode.
- Workspace transfer has no standalone CLI command and is exposed only via the API and Web UI.

## Remote Flow Dispatch and ConnectRPC Sandbox Commands (ADR 0009)

`apps/difflab-cli` connects local workstations and remote sandbox pods outbound to `apps/difflab-sandbox-api` over ConnectRPC (`ConnectSandboxRunner` in `libs/sandbox/src/runner`) with zero SSH access and zero inbound ports. Local workstation bootstrapping, local mux attach, and control-plane queue dispatch stay in `libs/difflab-sandbox`.

```mermaid
sequenceDiagram
  participant User
  participant CLI as difflab CLI
  participant Web as difflab-web (/api/sandboxes/dispatch)
  participant Svc as apps/difflab-sandbox-api (ConnectRPC)
  participant Runner as difflab sandbox up (--sandbox=host|docker)

  User->>CLI: difflab flow go autoreview --dispatch --target remote -p "..."
  CLI->>Web: POST /api/sandboxes/dispatch
  Web->>Svc: ConnectRPC ExecutionService.DispatchJob (Service JWT + sync_token)
  Runner->>Svc: Outbound RegisterRunner + WatchAssignments + ClaimJob
  Runner->>Web: HTTPS difflab sync at phase boundaries (FLOW.md + logs.jsonl)
  Svc->>Web: standardwebhooks signed state/completion callback
```

- **`difflab sandbox up [--sandbox=host|docker] [--once] [--sandbox-api-url <url>]`:** Runs `ConnectSandboxRunner` outbound against `apps/difflab-sandbox-api` with automatic stream reconnect, lease fencing cleanup, `CancelJob` termination, and zero-orphan local Docker containers.
- **`difflab flow go <flow> --dispatch [--target auto|local|remote]`:** Enqueues flows through `POST /api/sandboxes/dispatch` onto `apps/difflab-sandbox-api`. Local-only launches (`--local-mode host|docker`) remain available without SSH.
- **`difflab sandbox bootstrap`:** Installs mandatory platform tools (`difflab`, `diffbook`, `diffwiki`, `fnox`, `tmux`, `zinit`, `herdrcore`, `starship`) and merges org `mise.toml` with zero SSH CA setup.
- **`difflab sandbox attach [session]`:** Attaches interactively to the local `difflab-flows` `herdr` or `tmux` session only (remote SSH attach has been removed).
