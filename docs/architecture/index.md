# Difflab: software architecture

## Overview

Difflab is a developer platform for agent-assisted planning, code review, and workflow tracking. It serves engineers and coding agents across three runtime modes: a local mode on a developer machine, a hosted cloud mode on Vercel and Neon, and a self-hosted mode over PostgreSQL. Local operations run through the command-line tool, the stdio MCP (Model Context Protocol, a tool bridge for agents) server, and an optional local web UI without Docker or an account. Hosted and self-hosted deployments run one SvelteKit application that serves both the browser UI and a header-versioned JSON HTTP API for remote clients. Multi-language RPC SDKs, native desktop shells, and GCP compute services are out of scope.

## Requirement

### Functional

- Developers can manage workspaces, plans, reviews, and workflows locally through the CLI, agent tools, and a browser UI without creating a cloud account or running external services.
- Teams can access the same web experience and remote CLI operations against a hosted cloud deployment or a self-hosted instance, scoped by organization.
- Every signed-up user defines a unique organization handle/slug and automatically receives an org-level default team alongside their organization.
- Remote CLI callers receive an explicit upgrade error when their client version is incompatible with the target server.
- Hosted deployments restrict every organization and workspace operation to authenticated callers and authorized organization members.

### Non-Functional

- Local CLI and agent tool invocations complete in milliseconds and allow concurrent local readers and writers alongside a local browser session.
- Older installed CLI clients continue working across routine server releases without requiring immediate upgrades.
- Hosted deployments scale on demand without idle compute overhead and keep tenant data strictly isolated per organization.
- Uninitialized or misconfigured hosted instances refuse traffic before serving requests.

## Design

### Components and Responsibilities

```mermaid
flowchart TD
  subgraph Local["Developer Machine"]
    Agent["Coding Agent"] -->|"stdio MCP"| CLI["apps/difflab-cli"]
    UserLocal["Browser (optional)"] -->|"localhost"| WebLocal["apps/difflab-web (Node/Bun adapter)"]
    CLI -->|"local mode"| SQLite["local.sqlite (WAL)"]
    WebLocal -->|"local mode"| SQLite
  end

  subgraph Cloud["Hosted (Vercel + Neon) or Self-Hosted (Docker + PG)"]
    UserCloud["Browser"] -->|"HTTPS"| WebCloud["apps/difflab-web (SvelteKit UI + /api/*)"]
    CLI -->|"HTTPS JSON (/api/* + version headers)"| WebCloud
    WebCloud -->|"pg.Pool"| PG["PostgreSQL (Neon or Self-Hosted)"]
    WebCloud -.->|"OIDC (hosted)"| Kinde["Kinde Auth"]
  end

  subgraph Shared["Shared Workspace Libraries"]
    DB["libs/difflab-db"]
    Cfg["libs/difflab-config"]
    Client["libs/difflab-client-ts"]
  end

  CLI --> DB
  CLI --> Cfg
  CLI --> Client
  WebLocal --> DB
  WebCloud --> DB
  WebCloud --> Cfg
  WebCloud --> Client
```

- `apps/difflab-web` is the single SvelteKit + Hono application. It renders the web UI and exposes `/api/*` JSON endpoints with header-based version negotiation, browser SSE routes (`/api/flows/events`, `/api/sandboxes/events`), and `standardwebhooks` callback ingestion (`/api/integrations/sandbox/callback`).
- `apps/difflab-sandbox-api` is the isolated TypeScript/Bun ConnectRPC sandbox service (`proto/sandbox/v1/*.proto`) owning remote sandbox provisioning, PostgreSQL job queueing (`FOR UPDATE SKIP LOCKED`), outbound runner assignment streams, split-brain lease fencing, and signed callbacks with zero SSH.
- `apps/difflab-cli` owns local repository workflows, templates, native harness usage hooks, the stdio MCP server, `difflab server up|down`, and outbound ConnectRPC local/remote sandbox runners (`difflab sandbox up [--sandbox=host|docker]`, `--once`, `down`). It reads `local.sqlite` directly in local mode and calls `/api/*` through `libs/difflab-client-ts` in remote mode.
- `libs/sandbox` owns the zero-SSH `SandboxRuntime` drivers (`agent-sandbox`, `k8s-job`, `docker`), PostgreSQL `LISTEN/NOTIFY` `WakeBus` (with NATS JetStream seam), generated ConnectRPC `sandbox.v1` SDK/clients, secret env filtering, and the outbound `ConnectSandboxRunner`.
- `libs/difflab-db` owns Kysely queries, Zod domain models, RLS policies, `user_oidc_identities`, isolated sandbox execution tables, and migrations (`0001..0022`) for both SQLite (local) and PostgreSQL (hosted and self-hosted).
- `libs/difflab-client-ts` owns the shared Zod API schemas and typed HTTP JSON client for `/api/*`.
- `libs/difflab-config` resolves environment variables, state directory paths, and `difflab.yaml` repository manifests.
- `libs/difflab-storage` provides separated `localStore` (`difflab-storage/local`) and `remoteStore` (`difflab-storage/remote`, S3/GCS + canonical keys) artifact storage APIs.
- `libs/difflab-templates` owns bundled Difflab templates, `TemplateService` scaffolding (`difflab-templates/service`), and pure structured artifact parsers via `defineArtifact` (`FlowArtifact`, `PlanArtifact`, `ReviewArtifact`, `BlameArtifact`, `RootCauseArtifact`, `ImportedArtifact`, `ProgressLogArtifact`).
- `libs/diffagent-agent-gateway` is an unpublished local workspace library that isolates coding-agent harness integrations (native hook adapters, host detection, usage/transcript extraction, and future delegation and AG-UI chat adapters) for eventual extraction into `diffagent`.
- `apps/difflab-cli` embeds the `adapter-node` build of `apps/difflab-web` under `dist/web/` so `difflab server up` runs locally with zero Docker and zero version drift.
- A separate `cloudvoyant/difflab-io` deployment repository provisions hosted Vercel, Neon, and Kinde infrastructure with Premise Pulumi and OpenBase against pinned releases of this repository.

### Data and Control Flow

```mermaid
sequenceDiagram
  participant CLI as "difflab-cli (remote)"
  participant Web as "apps/difflab-web (/api/*)"
  participant Auth as "Auth & Version Gate"
  participant DB as "libs/difflab-db (PostgreSQL)"

  CLI->>Web: HTTP JSON + x-difflab-api-version + x-difflab-client-version + Authorization + x-difflab-org
  Web->>Auth: Inspect API version, client version, credentials, and organization
  alt Unsupported API version or outdated client
    Auth-->>CLI: 426 Upgrade Required (minClientVersion, supportedApiVersions)
  else Missing or invalid credentials
    Auth-->>CLI: 401 Unauthorized
  else Authorized
    Auth->>Web: Parse payload with shared Zod schema
    Web->>DB: Run organization-scoped query
    DB-->>Web: Domain entity or semantic error
    Web-->>CLI: HTTP JSON + x-difflab-api-version + x-difflab-latest-client-version (+ deprecation if retiring)
  end
```

In local mode, `apps/difflab-cli` and a local `difflab server up` process open `$DIFFLAB_HOME/local.sqlite` directly through `libs/difflab-db` in WAL (write-ahead logging, a mode that lets readers and writers run together) mode. Authentication is bypassed on loopback and organization scope defaults to `local`.

In hosted and self-hosted modes, browser sessions authenticate through SvelteKit server hooks and cookies (completing organization handle onboarding on first sign-in), while remote CLI requests send `Authorization: Bearer <token>`, `x-difflab-org` (with deprecated fallback `x-difflab-workspace` on API version `2026-11-01`), `x-difflab-api-version`, and `x-difflab-client-version` to `/api/*`. Both paths call the same server domain services backed by `libs/difflab-db` over PostgreSQL.

### Interfaces and Contracts

#### Runtime Modes

| Mode | Web Runtime | Database | Auth | Provisioning |
| :-- | :-- | :-- | :-- | :-- |
| Local (`difflab ui`) | SvelteKit (`adapter-node` / Bun) on `127.0.0.1` | `$DIFFLAB_HOME/local.sqlite` | Loopback bypass | Local CLI (`@difflab/difflab-web@<cliVersion>`) |
| Hosted (Vercel) | SvelteKit (`adapter-vercel`) | Neon PostgreSQL (`neon.Database`) | Generic OIDC (wired to Kinde in `cloudvoyant/difflab-io`) + Bearer token (CLI) | OpenBase (`vercel.WebApp` + `neon.Database`) |
| Self-hosted | SvelteKit (`adapter-node`) in container | PostgreSQL | Configured auth or Bearer token | Docker Compose (`ghcr.io/difflab-io/difflab-web`) |

#### HTTP Endpoints

| Endpoint | Scope | Contract |
| :-- | :-- | :-- |
| `GET /api/health` | All modes | Returns `{ ok, mode, apiVersion, supportedApiVersions, minClientVersion, latestClientVersion }`. |
| `/api/*` | All modes | Stable JSON HTTP endpoints parsed with shared Zod schemas from `libs/difflab-client-ts`. |

#### API Version and Auth Headers

| Header | Direction / Scope | Contract |
| :-- | :-- | :-- |
| `x-difflab-api-version` | Request and response | Negotiates the API contract version without changing URLs. Missing request header defaults to the latest version. |
| `x-difflab-client-version` | Request (remote CLI) | Semver string sent by `libs/difflab-client-ts`. Server returns `426` when below `minClientVersion`. |
| `x-difflab-latest-client-version` | Response (all `/api/*`) | Latest published CLI version so `difflab-cli` prints a non-blocking update notice on `stderr`. |
| `deprecation` and `sunset` | Response (retiring version) | Standard HTTP headers warning `difflab-cli` before an API version is removed. |
| `Authorization: Bearer <token>` | Request (hosted, self-hosted) | Required on remote CLI requests. Compared in constant time or parsed as a signed token. |
| `x-difflab-org` | Request (hosted, self-hosted) | Required organization identifier/handle (`1..64` characters) for tenant scoping. (`x-difflab-workspace` remains accepted as a deprecated alias for API version `2026-11-01`.) |

## Implementation

### SvelteKit Adapter and Local Packaging

### Single Dual-Dialect Persistence Package (`libs/difflab-db`)

`libs/difflab-db` remains the single dual-dialect Kysely package (`pg.Pool` for PostgreSQL cloud/self-hosted mode, lazily loaded `bun:sqlite` for local CLI/MCP and zero-Docker `DIFFLAB_MODE=local`), keeping additive migrations (`0001_initial`..`0023_webhooks_outbox`) tagged with `defineSharedMigration` and `defineCloudMigration` so existing SQLite and PostgreSQL stores upgrade seamlessly.

### Product-Ejection OIDC Identity Decoupling

Every domain table in PostgreSQL references internal `users.id` (always a freshly generated UUID in Difflab Postgres, never an IdP `sub` even when UUID-formatted). `user_oidc_identities` maps `(oidc_issuer, oidc_sub)` uniquely to `users.id`: logins resolve `(oidc_issuer, oidc_sub)` first, and re-link to an existing `users.email` row only when `email_verified === true` (returning `403` when unverified). Organizations, teams, and roles live exclusively in Difflab Postgres so cutting over between OIDC providers (Dex, Kinde, Better Auth, or self-hosted IdPs) requires zero foreign-key migration.

### Container-First Packaging and Kubernetes Deployment

`apps/difflab-web/svelte.config.js` builds exclusively with `@sveltejs/adapter-node` (`@sveltejs/adapter-vercel` and `VERCEL=1` glue have been removed) into a non-root OCI container (`USER 10001:10001`), emitting structured Cloud Logging JSONL wide events (`DIFFLAB_LOG=info`, `DIFFLAB_LOG_FORMAT=jsonl`) with `x-request-id` correlation, `/api/healthz` and `/api/readyz` probes, and graceful `SIGTERM` drain (`SHUTDOWN_TIMEOUT`). Local zero-Docker `difflab server up` launches the bundled Node server in `DIFFLAB_MODE=local`. Hosted SaaS deployments run in the companion `cloudvoyant/difflab-io` repository on OpenBase Kubernetes (Envoy Gateway, Knative Serving, `cert-manager`, Neon PostgreSQL, Workload Identity GCS, and `kubernetes-sigs/agent-sandbox` gVisor pools; see [ADR 0009](../../adr/0009-sandbox-connectrpc-service-and-persistence-split/ADR.md) and [./deployment.md](./deployment.md)).

### Header-Negotiated JSON API and Compatibility

Stable `/api/*` routes replace Protocol Buffers and `buf` code generation with shared Zod schemas in `libs/difflab-client-ts`. SvelteKit server middleware handles `x-difflab-api-version` and `x-difflab-client-version` in one place so clients do not change URLs across versions. Additive JSON changes stay within the active version, and client response schemas ignore unknown fields so older CLI binaries keep working against newer deployments. Every `/api/*` response includes `x-difflab-latest-client-version` (and `deprecation` or `sunset` when a version is retiring) so the local CLI notifies users of updates automatically, while unsupported versions return `426 Upgrade Required`. As `/api/*` routes land in `apps/difflab-web`, `apps/difflab-api` is retired.

### Hosted Cloud Topology (`cloudvoyant/difflab-io`)

```mermaid
flowchart TD
  Upstream["difflab-io/difflab (pinned release)"] -->|"checkout or submodule"| CloudRepo["cloudvoyant/difflab-io repo"]
  Platform["Org Platform Stack (infra/platform)"] -->|"openbase.LookupPlatform"| Shared["infra/shared/main.go"]
  CloudRepo --> Shared
  Shared --> VProj["vercel.NewProject (web)"]
  Shared --> NProj["neon.NewProject (db)"]
  Shared --> KProj["kinde.NewProject (auth, optional)"]
  VProj -->|"vercel.LookupProject"| Env["infra/env/main.go (dev, stage, prod, preview-*)"]
  NProj -->|"neon.LookupProject"| Env
  KProj -->|"kinde.LookupProject"| Env
  Env --> NDB["neon.NewDatabase (copy-on-write branch)"]
  Env --> KApp["kinde.NewOidcApp (optional)"]
  Env --> VWeb["vercel.NewWebApp (SourceDir: apps/difflab-web)"]
  NDB -->|"DATABASE_URL secret"| VWeb
  KApp -->|"OIDC env and secret"| VWeb
```

This repository stays vendor-neutral and ships no cloud infrastructure code. The separate `cloudvoyant/difflab-io` repository runs `pm infra apply --shared` once for `infra/shared` and `pm infra apply --env <env>` per environment (`dev`, `stage`, `prod`, `preview-<slug>`). Database migrations run against `DATABASE_URL` before each deployment through the `migrate` task in `mise.toml`. No GCP compute resources are provisioned.

### Dual-Dialect Storage Boundary

`libs/difflab-db` keeps SQLite (`bun:sqlite`) for concurrent local CLI, MCP, and local UI access and PostgreSQL (`pg.Pool`) for hosted and self-hosted deployments. The SQLite adapter must load lazily only when the SQLite dialect is selected so Vercel Node serverless bundles never import `bun:sqlite` at startup.

## References

- Authentication architecture (Better Auth stateless OIDC and key restrictions): [./auth/index.md](./auth/index.md)
- Deployment architecture (Vercel, self-hosted, and local): [./deployment.md](./deployment.md)
- Dual-dialect database architecture: [./difflab-db/index.md](./difflab-db/index.md)
- Configuration architecture: [./difflab-config/index.md](./difflab-config/index.md)
- Environment variables and state layout: [../environment.md](../environment.md)
- Core product concepts PRD: [../../prd/0001-core-concepts/README.md](../../prd/0001-core-concepts/README.md)
- CLI architecture: [./difflab-cli/index.md](./difflab-cli/index.md)
- Web app architecture and feature public APIs: [./difflab-web/index.md](./difflab-web/index.md)
- Artifact template parsers architecture: [./difflab-templates/index.md](./difflab-templates/index.md)
- Artifact storage adapters architecture: [./difflab-storage/index.md](./difflab-storage/index.md)
- Client SDK architecture: [./difflab-client-ts/index.md](./difflab-client-ts/index.md)
- Flow metrics and bot attribution architecture: [./metrics.md](./metrics.md)
- Coding-agent harness gateway architecture (unpublished local module): [./diffagent-agent-gateway/index.md](./diffagent-agent-gateway/index.md)
<<<<<<< HEAD
- OpenBase Vercel provider architecture: `github.com/cloudvoyant/openbase/docs/architecture/providers/vercel/index.md`

=======
>>>>>>> efbb3ac (refactor(sandbox,web,cli): make difflab-sandbox-api sole backend and prune GCE, Vercel, WS hub, and SSH CA (DIFF-446))
## Namespaces, Remote Sync, and Read-Only UI (ADR 0003)

`difflab-storage` provides `localStore` (`difflab-storage/local` for local `$DIFFLAB_HOME/workspaces/` reads) and `remoteStore` (`difflab-storage/remote` for `s3` self-hosted and `gcs` SaaS object storage plus canonical UUID-scoped keys), consumed by `difflab-web`'s `ArtifactService` and `SyncService` alongside minimal Helical UI read-only views at `/[owner=owner]/[workspace]/{,plans,flows,reviews}`. See [./difflab-storage/index.md](./difflab-storage/index.md), [./sync/index.md](./sync/index.md), and [ADR 0003](../../adr/0003-namespaces-object-storage-and-sync/ADR.md).

## Workstations, Sandboxes, and Remote Execution (ADR 0009)

Difflab isolates all remote sandbox provisioning and outbound runner orchestration inside `apps/difflab-sandbox-api` behind `proto/sandbox/v1/*.proto` (`@connectrpc/connect` over `h2c` / HTTP/1.1) with zero SSH access into remote sandboxes. Legacy GCE (`libs/difflab-gce-sandbox-provider`), WebSocket runner hubs, `SandboxProvider` adapters, and SSH User CA signing (`utils/sshx`) have been removed.

```mermaid
flowchart LR
  CLI["difflab flow go --dispatch / Web UI"] -->|"POST /api/sandboxes/dispatch"| Web["difflab-web SandboxRunnerService"]
  Web -->|"ConnectRPC sandbox.v1 (Service JWT)"| Svc["apps/difflab-sandbox-api"]
  Svc -->|"docker / k8s-job / agent-sandbox (zero SSH)"| Compute["Remote Sandbox Pod / Container"]
  Runner["difflab sandbox up --sandbox=host|docker"] -->|"Outbound ConnectRPC WatchAssignments"| Svc
  Svc -->|"standardwebhooks signed callbacks"| Web
  Web -->|"SSE /api/flows/events & /api/sandboxes/events"| Browser["Web Browser"]
```

- **Sole ConnectRPC sandbox backend:** `apps/difflab-web` dispatches jobs, lists or revokes runners, mints ConnectRPC runner tokens, cancels or retries jobs, and releases sandboxes strictly through `apps/difflab-sandbox-api` (`SANDBOX_API_URL`).
- **Declarative workstation layer:** Organizations store `mise.toml` (and optional `fnox.toml`) in `workstation_configs` and `sandbox_policies`; `utils/misex` validates and merges org tool declarations without storing plaintext secrets.
- **Zero-SSH remote sandboxes:** Remote sandboxes expose zero inbound ports and include no `sshd` or SSH User CA certificates. Operators observe progress via phase-boundary `difflab sync` uploads (`FLOW.md` + `logs.jsonl`), live SSE status/phase events, bounded failure `log_tail`, `CancelJob`, and `ReleaseSandbox`.
- **Local workstation isolation:** Developers connect laptop runners with `difflab sandbox up --sandbox=host|docker --sandbox-api-url <url>` (`libs/sandbox/src/runner`), claiming only jobs targeted at their own `(organization_id, user_id)` and attaching locally with `difflab sandbox attach`.
