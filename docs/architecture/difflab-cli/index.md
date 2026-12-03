# Difflab CLI: software architecture

## Overview

`apps/difflab-cli` is the local developer binary (`difflab`) and stdio MCP (Model Context Protocol, a tool bridge for coding agents) server. It runs on a developer machine and serves two callers: humans in a terminal and coding agents over stdio. The CLI owns machine-local operations (templates, repository symlinks, progress logs, agent registration, and environment checks) and routes shared workspace state (projects and Git repository links) either to a remote `apps/difflab-web` `/api/*` HTTP endpoint or to local SQLite when no remote server is configured. Hosting a multi-tenant web UI, managing PostgreSQL connections directly, and running a persistent background API daemon are out of scope.

## Requirement

### Functional

- Developers and coding agents can run machine-local workflows (`setup`, `templates`, `scaffold`, `log_append`, `mcp setup`, and repository `.difflab` symlinks) with no network connection or remote server.
- For workspace-backed API operations (`project add`, `project list`, `init`, `project_context`), the CLI targets the remote Difflab API by default unless the user overrides `DIFFLAB_API_URL` for a self-hosted or local server setup, or selects direct offline SQLite mode (`DIFFLAB_MODE=local`).
- Developers can run `difflab server up` to launch the embedded `apps/difflab-web` server with no auth on loopback (`127.0.0.1`) and `$DIFFLAB_HOME/local.sqlite` by default, and enable `token` or `oidc` auth and PostgreSQL automatically when the corresponding environment variables are configured.
- Remote CLI callers fail fast with an explicit upgrade message when the target server rejects their client version with `426 Upgrade Required`, and receive non-blocking update notices on `stderr` when a newer CLI exists.

### Non-Functional

- Local CLI commands and stdio MCP tool calls complete in milliseconds without spawning or managing a background API daemon.
- Switching remote transport from Connect RPC (`apps/difflab-api`) to header-versioned `/api/*` JSON (`apps/difflab-web`) isolates changes to `src/context.ts`, `src/cli.ts`, and `libs/difflab-client-ts`.
- Connected remote mode never creates or reads `$DIFFLAB_HOME/local.sqlite`, keeping the remote or containerized PostgreSQL database as the single source of truth.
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
      CmdLocal["CLI: setup, templates, mcp, server up"]
      McpLocal["MCP: template_list, scaffold, log_append"]
    end
    subgraph HybridCmds["Hybrid (Local Disk + Workspace Backend)"]
      CmdHybrid["CLI: init"]
      McpHybrid["MCP: project_context"]
    end
    subgraph BackendCmds["Workspace-Backed (Default Remote API, Override, or Local SQLite)"]
      CmdBackend["CLI: project add, project list"]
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
    ModProj["projects/ (repo-store.ts, tools.ts)"]
    ModCtx["context.ts (ProjectBackend seam)"]
  end

  CmdLocal --> ModSetup
  CmdLocal --> ModTpl
  CmdLocal --> ModMcp
  CmdLocal --> ModServer
  McpLocal --> ModTools
  ModTools --> ModTpl
  ModTools --> ModLogs
  ModTools --> ModProj
  CmdHybrid --> ModProj
  CmdHybrid --> ModCtx
  McpHybrid --> ModProj
  McpHybrid --> ModCtx
  CmdBackend --> ModCtx

  subgraph Targets["5. Storage and Runtime Targets"]
    Disk["Local Filesystem ($DIFFLAB_HOME, .difflab/, logs.txt)"]
    SQLite["libs/difflab-db -> local.sqlite (DIFFLAB_MODE=local)"]
    WebAPI["libs/difflab-client-ts (openapi-fetch) -> apps/difflab-web /api/*"]
  end

  ModSetup --> Disk
  ModTpl --> Disk
  ModLogs --> Disk
  ModMcp --> Disk
  ModProj --> Disk
  ModServer -->|"default: no auth on 127.0.0.1"| SQLite
  ModServer -->|"when auth/DB env vars set"| WebAPI
  ModCtx -->|"DIFFLAB_MODE=local"| SQLite
  ModCtx -->|"default remote API or DIFFLAB_API_URL override"| WebAPI
```

- `src/index.ts` configures wide-event logging via `utils/logx`, injects `PREMISE_PACKAGE_VERSION`, and invokes `createProgram`.
- `src/cli.ts` defines the Commander command tree (`setup`, `project add`, `project list`, `init`, `mcp serve`, `mcp setup`, `templates list`, `templates scaffold`, `server up`) and translates backend errors into exit code `1`.
- `src/mcp/server.ts` exposes the stdio MCP server by registering `projectTools`, `templateTools`, and `logTools` over the same internal modules. MCP is a transport adapter, not a separate service.
- `src/context.ts` owns the `ProjectBackend` seam (`withProjectBackend`, `readProjectContext`, `getProjectContext`). It is the only module in `apps/difflab-cli` that switches between the remote API (default or `DIFFLAB_API_URL` override) and direct local SQLite (`DIFFLAB_MODE=local`).
- `src/projects/repo-store.ts` manages local repository wiring (`preflightRepoStore`, `ensureRepoStore`, `checkRepoStore`) for `.difflab` symlinks and `.git/info/exclude`.
- `src/templates/` owns bundled template unpacking into `$DIFFLAB_HOME/templates/` and non-overwriting file scaffolding.
- `src/logs/` appends locally timestamped lines to `logs.txt` inside an existing plan or review directory.
- `src/setup/` runs non-mutating readiness checks for `git`, `bun`, `npx`, `gh`/`glab`, templates, and global hooks.
- `src/agents/` and `src/mcp/setup.ts` register the `difflab mcp serve` command in local coding agent configuration files.
- `src/commands/server.ts` implements `difflab server up`: it launches the embedded `dist/web/index.js` server on loopback (`127.0.0.1`) with auth disabled and `$DIFFLAB_HOME/local.sqlite` by default, and enables `token` or `oidc` auth and PostgreSQL automatically when the corresponding environment variables are configured.

### Data and Control Flow

#### Backend Selection Across Deployment Models

```mermaid
flowchart TD
  Op["CLI command or MCP tool invocation"] --> Kind{"Needs workspace DB state?"}
  Kind -->|"No (setup, templates, scaffold, log_append, mcp setup)"| LocalOnly["Run locally on disk; zero DB or network access"]
  Kind -->|"Yes (project add/list, init, project_context)"| Target{"DIFFLAB_MODE or DIFFLAB_API_URL?"}
  Target -->|"Default (remote API)"| Remote["libs/difflab-client-ts -> default remote Difflab API"]
  Target -->|"DIFFLAB_API_URL set (self-hosted or local server up)"| Override["libs/difflab-client-ts -> overridden DIFFLAB_API_URL"]
  Target -->|"DIFFLAB_MODE=local (offline SQLite)"| LocalDB["libs/difflab-db -> $DIFFLAB_HOME/local.sqlite (WAL)"]
  Remote --> PostInit{"Command is init?"}
  Override --> PostInit
  LocalDB --> PostInit
  PostInit -->|"Yes"| WireRepo["Write difflab.yaml, .difflab symlink, and .git/info/exclude locally"]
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

  Caller->>CLI: Run project add, project list, init, or project_context
  CLI->>Client: Call /api/projects* with apiUrl, clientVersion, and optional token/workspace
  Client->>Web: HTTP JSON + x-difflab-api-version + x-difflab-client-version (+ auth headers when configured)
  Web->>DB: Run workspace-scoped query
  DB-->>Web: Project or Git remote rows
  Web-->>Client: JSON + x-difflab-api-version + x-difflab-latest-client-version
  Client->>Client: Decode JSON (ignoring unknown fields) and emit stderr notice if newer
  Client-->>CLI: Typed OpenAPI response
  CLI-->>Caller: Formatted output or MCP structuredContent
```

By default, workspace-backed CLI commands call the remote Difflab API over HTTPS using `libs/difflab-client-ts`. Users running a self-hosted instance or a local `difflab server up` process override `DIFFLAB_API_URL` so the CLI targets their server instead.

When `DIFFLAB_MODE=local` is set without `DIFFLAB_API_URL`, `withProjectBackend` opens `$DIFFLAB_HOME/local.sqlite` directly in WAL (write-ahead logging, a mode that lets readers and writers run together) mode. Running `difflab server up` with default environment variables launches the embedded `apps/difflab-web` server on `127.0.0.1` with auth disabled (`DIFFLAB_AUTH_PROVIDER=local`) against that same `local.sqlite`; setting `DIFFLAB_AUTH_PROVIDER` (`token` or `oidc`), `DIFFLAB_API_TOKEN`, `OIDC_*`, or `DATABASE_URL` activates auth and PostgreSQL automatically.

### Interfaces and Contracts

#### Command and MCP Tool Boundary

| Surface | Command or Tool | Local Filesystem | Workspace State (`local.sqlite` or `/api/*`) | Works Offline Without Remote |
| :--- | :--- | :--- | :--- | :--- |
| CLI | `difflab setup` | Reads tools, templates, hooks | None | Yes |
| CLI | `difflab templates list`, `scaffold` | Reads/writes `$DIFFLAB_HOME/templates/` and target files | None | Yes |
| CLI | `difflab mcp serve`, `mcp setup` | Reads/writes local agent MCP configs | None | Yes |
| CLI | `difflab server up` | Launches embedded `dist/web/index.js` | `local.sqlite` (no auth) by default; honors auth/DB env vars | Yes |
| CLI | `difflab project add`, `project list` | None | Default remote API, `DIFFLAB_API_URL` override, or `local.sqlite` (`DIFFLAB_MODE=local`) | Yes (with `DIFFLAB_MODE=local`) |
| CLI | `difflab init <project>` | Writes `difflab.yaml`, `.difflab` symlink, `.git/info/exclude` | Default remote API, `DIFFLAB_API_URL` override, or `local.sqlite` (`DIFFLAB_MODE=local`) | Yes (with `DIFFLAB_MODE=local`) |
| MCP | `template_list`, `scaffold` | Reads/writes `$DIFFLAB_HOME/templates/` and repo files | None | Yes |
| MCP | `log_append` | Appends to `.difflab/.../logs.txt` | None | Yes |
| MCP | `project_context` | Reads `difflab.yaml`, Git origin, `.difflab` symlink | Default remote API, `DIFFLAB_API_URL` override, or `local.sqlite` (`DIFFLAB_MODE=local`) | Yes (with `DIFFLAB_MODE=local`) |

#### Deployment Model Matrix

| Model | CLI Configuration | Server Process | Auth | Database |
| :--- | :--- | :--- | :--- | :--- |
| 1. Hosted Cloud (Default) | Default remote Difflab API (+ token + workspace) | Vercel (`apps/difflab-web`, `VERCEL=1`) | OIDC (UI) + Bearer token (CLI) | Neon PostgreSQL |
| 2. Self-Hosted / Local Server | `DIFFLAB_API_URL=http://127.0.0.1:<port>` or custom URL | `difflab server up` (embedded `dist/web/`) | Disabled by default on loopback; `token` or `oidc` when env vars set | `$DIFFLAB_HOME/local.sqlite` or `DATABASE_URL` |
| 3. Offline Direct SQLite | `DIFFLAB_MODE=local` (no `DIFFLAB_API_URL`) | None | None | `$DIFFLAB_HOME/local.sqlite` (WAL) |

#### Internal Backend Seam (`apps/difflab-cli/src/context.ts`)

```ts
export type ProjectRecord = {
  key: string
  name: string
  repositories: Array<{ id: string; remoteUrl: string; slug: string }>
}

export type ProjectBackend = {
  createProject(input: {
    key: string
    name: string
    repositoryUrls: string[]
  }): Promise<ProjectRecord>
  listProjects(): Promise<ProjectRecord[]>
  getProject(key: string): Promise<ProjectRecord | undefined>
  linkRepository(input: { projectKey: string; remoteUrl: string }): Promise<void>
}
```

## Implementation

### Deprecating Connect RPC for Header-Versioned Web JSON API

Today `src/context.ts` calls `createDifflabClient` from `libs/difflab-client-ts` over Connect JSON-RPC (`DIFFLAB_RPC_URL` -> `apps/difflab-api`), and `src/cli.ts` catches `ConnectError`. Because `ProjectBackend` isolates all remote transport inside `src/context.ts`, retiring Connect RPC in `DIFF-322` requires only three localized changes in `apps/difflab-cli`:

1. Read `DIFFLAB_API_URL` instead of `DIFFLAB_RPC_URL` from `libs/difflab-config`.
2. Pass `apiUrl` and `clientVersion` (`PREMISE_PACKAGE_VERSION`) into `createDifflabClient` so remote calls send `x-difflab-api-version` and `x-difflab-client-version`.
3. Replace `ConnectError` checks in `src/cli.ts` and `src/context.ts` with `DifflabApiError` and `DifflabUpgradeRequiredError`.

No MCP tool definition, template operation, log store, or repository store changes during this migration.

### Local SQLite Concurrency and Migration Guardrails

Connected modes (Model 1 SaaS and Model 2 Docker Compose) keep all database access behind `apps/difflab-web` and PostgreSQL, so the CLI never competes for database locks or schema migrations.

In standalone offline mode (`DIFFLAB_MODE=local`), CLI commands, stdio MCP sessions, and an optional `difflab server up` process share `$DIFFLAB_HOME/local.sqlite`. `libs/difflab-db` sets `PRAGMA journal_mode = WAL`, `PRAGMA foreign_keys = ON`, and `PRAGMA busy_timeout = 5000` so concurrent reads and writes succeed. `difflab server up` launches the embedded `dist/web/index.js` build bundled inside `@difflab/difflab-cli`, eliminating schema drift between the CLI and local web server.

Two local SQLite edge cases remain tracked as follow-up hardening in `libs/difflab-db`:

- Cold-start initialization checks `lstatOrNull(local.sqlite)` before running `DifflabDb.migrate()`, which can race if two processes start simultaneously against an empty `$DIFFLAB_HOME`.
- Future shared migrations (`0003_*`) on an existing `local.sqlite` currently fail `assertSchemaReady` instead of auto-migrating under a lock.

### Future Sync Boundary (Plans, Reviews, and Workflows)

Plans, reviews, and progress logs currently live only as files under `.difflab/` so agents can read and edit them with zero latency and full offline support. When future tickets add remote sync for plans and reviews, local files remain the working copy on disk while a sync adapter calls `libs/difflab-client-ts` `/api/*` endpoints whenever `DIFFLAB_API_URL` is configured. Offline-only workflows continue to work when remote sync is unavailable.

## References

- System architecture overview: [../index.md](../index.md)
- Deployment architecture (SaaS, self-hosted containers, local): [../deployment.md](../deployment.md)
- Dual-dialect database architecture: [../difflab-db/index.md](../difflab-db/index.md)
- Client library architecture: [../difflab-client-ts/index.md](../difflab-client-ts/index.md)
- Configuration architecture: [../difflab-config/index.md](../difflab-config/index.md)
- CLI entry point and backend seam: [../../../apps/difflab-cli/src/context.ts](../../../apps/difflab-cli/src/context.ts)
- API migration plan (`DIFF-322`): `.difflab/plans/261125-difflab-web-api-migration/PLAN.md`
