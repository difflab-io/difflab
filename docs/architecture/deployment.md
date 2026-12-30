# Difflab Deployment: software architecture

## Overview

This document defines how `apps/difflab-web` builds, validates startup, exposes Kubernetes health probes, emits structured logs, drains cleanly on `SIGTERM`, and runs across Kubernetes clusters, self-hosted Docker Compose stacks, and local developer environments. This repository (`difflab-io/difflab`) owns the vendor-neutral application code, non-root OCI container build (`apps/difflab-web/Dockerfile`), and Docker Compose stack (`docker-compose.yml` including `apps/difflab-web/docker-compose.yml`) backed by PostgreSQL and Apache-2.0 VersityGW. Every container image and runtime dependency uses a permissive license (`Apache-2.0`, `MIT`, `BSD`, `ISC`, or `PostgreSQL`); AGPLv3 MinIO is excluded. Hosted SaaS infrastructure stacks live in `cloudvoyant/difflab-io`.

## Requirement

### Functional

- Kubernetes and self-hosted orchestrators can check process liveness on `GET /api/healthz` without hitting the database and check traffic readiness on `GET /api/readyz` against live database schema readiness (`assertSchemaReady()`), both without caller auth or API version headers.
- Container startup validates configuration, auth mode, database schema readiness, and object storage setup before binding a TCP port, aborting with a nonzero exit code and structured error log when invalid.
- Sending `SIGTERM` or `SIGINT` flips `GET /api/readyz` to `503`, stops accepting new connections, drains in-flight requests within a bounded timeout, closes database connections, and exits `0`.
- Container logs default to structured JSONL wide events (`DIFFLAB_LOG=info`, `DIFFLAB_LOG_FORMAT=jsonl`) with GCP Cloud Logging `severity` fields and `x-request-id` correlation echoed on HTTP responses.
- Self-hosters can run the full web stack locally with `docker compose up` against PostgreSQL 16 and Apache-2.0 VersityGW (`versity/versitygw:v1.12.0`).

### Non-Functional

- The `apps/difflab-web` OCI image runs as a numeric non-root user (`USER 10001:10001`) compatible with Kubernetes `runAsNonRoot: true`.
- Readiness failures sanitize error output so database credentials never appear in HTTP responses.
- Every shipped container image and dependency adheres strictly to permissive licenses (`Apache-2.0`, `MIT`, `BSD`, `ISC`, or `PostgreSQL`).
- Local developer CLI sessions remain supported without requiring Docker until the Wave 2 Postgres/CLI split (`DIFF-444`).

## Design

### Components and Responsibilities

```mermaid
flowchart TD
  subgraph OSS["difflab-io/difflab (Container-First OSS Repo)"]
    Src["apps/difflab-web (SvelteKit + Hono API)"] -->|"default build"| NBuild["@sveltejs/adapter-node (build/server.js)"]
    NBuild --> OCI["Non-root OCI Image (UID 10001, JSONL logs)"]

    subgraph K8s["1. Kubernetes / Hosted GKE"]
      OCI --> Probes["/api/healthz & /api/readyz + SIGTERM drain"]
      OCI --> CloudPG["Managed / Neon PostgreSQL"]
      OCI --> CloudObj["GCS / S3 / R2 Object Storage"]
      OCI --> CloudLogs["stderr JSONL + severity + x-request-id"]
    end

    subgraph Compose["2. Local & Self-Hosted Docker Compose"]
      OCI --> DC["docker-compose.yml -> apps/difflab-web/docker-compose.yml"]
      DC --> PG16["postgres:16-alpine (PostgreSQL license)"]
      DC --> VGW["versity/versitygw:v1.12.0 (Apache-2.0 S3)"]
      DC --> Dex["dexidp/dex (Apache-2.0 local OIDC)"]
    end
  end
```

- `apps/difflab-web/src/hooks.server.ts` configures container-first JSONL logging (`DIFFLAB_LOG=info`, `DIFFLAB_LOG_FORMAT=jsonl`) and runs `ensureWebStartupReady()` inside SvelteKit's `ServerInit` before `@sveltejs/adapter-node`'s `build/index.js` binds a port, composes `loggingHook` (`x-request-id` + wide events) and `authHook` from `src/lib/server/hooks/` via `sequence(...)`, and hooks `@sveltejs/adapter-node`'s `sveltekit:shutdown` lifecycle to close the database pool cleanly on `SIGTERM`/`SIGINT`.
- `apps/difflab-web/src/server.ts` stays a thin wrapper around `@sveltejs/adapter-node`'s `build/index.js` that attaches only the legacy `/api/sandboxes/runners/ws` WebSocket upgrade handler until Wave 4 (`DIFF-446`) removes it.
- `apps/difflab-web/src/lib/server/runtime.ts` exposes the strongly typed `globalThis.__difflabWebRuntime` singleton and `globalThis.__difflabWebShuttingDown` flag declared in `apps/difflab-web/src/app.d.ts`.
- `apps/difflab-web/src/lib/server/api/routes/health.ts` mounts unauthenticated, version-independent `/api/healthz` and `/api/readyz` routes before version and auth middleware while keeping `/api/health` backward-compatible for CLI and UI callers.
- `apps/difflab-web/Dockerfile` builds a non-root (`USER 10001:10001`) Bun Alpine image with `NODE_ENV=production` and a container `HEALTHCHECK` against `/api/healthz`; `apps/difflab-web` defaults to `DIFFLAB_LOG=info` and `DIFFLAB_LOG_FORMAT=jsonl` in runtime code.
- Root `docker-compose.yml` includes `apps/difflab-web/docker-compose.yml`, which pairs `postgres:16-alpine`, a one-shot `migrate` service, Apache-2.0 `versity/versitygw:v1.12.0` (`posix` backend on `:9000` with `/health`), `s3-init` bucket bootstrap, optional `dex` OIDC, and `web`.

### Data and Control Flow

#### Startup, Probes, and Graceful Shutdown

```mermaid
sequenceDiagram
  participant K8s as "Kubelet / Docker"
  participant Web as "difflab-web (UID 10001)"
  participant PG as "PostgreSQL"

  Web->>Web: Validate config, auth provider, storage (ensureWebStartupReady)
  Web->>PG: Connect + assertSchemaReady()
  PG-->>Web: All migrations applied
  Web->>Web: Bind HOST:PORT and log difflab-web.server.listening (JSONL)
  K8s->>Web: GET /api/healthz (x-request-id)
  Web-->>K8s: 200 { ok: true, status: "alive" } + x-request-id
  K8s->>Web: GET /api/readyz (x-request-id)
  Web->>PG: assertSchemaReady()
  PG-->>Web: Ready
  Web-->>K8s: 200 { ok: true, status: "ready" } + x-request-id
  K8s->>Web: SIGTERM
  Web->>Web: beginShutdown() -> /api/readyz returns 503 draining
  Web->>Web: Close WS hub, stop new HTTP accepts, drain in-flight requests
  Web->>PG: Close pg.Pool (runtime.close)
  Web-->>K8s: Log difflab-web.shutdown.completed (JSONL) + exit 0
```

#### Self-Hosted Docker Compose (PostgreSQL + Apache-2.0 VersityGW)

```mermaid
sequenceDiagram
  participant Op as "Operator (docker compose up)"
  participant PG as "postgres:16-alpine"
  participant VGW as "versity/versitygw:v1.12.0"
  participant Init as "migrate + s3-init"
  participant Web as "difflab-web:local"

  Op->>PG: Start Postgres (pg_isready healthcheck)
  Op->>VGW: Start VersityGW POSIX on :9000 (/health)
  Op->>Init: Run DifflabDb.migrate() and create S3 bucket "difflab"
  Init-->>Op: Exit 0 (service_completed_successfully)
  Op->>Web: Start web container (non-root 10001, JSONL logs)
  Web->>PG: assertSchemaReady() -> /api/readyz 200
  Web->>VGW: Presigned PUT / GET artifact sync over S3 API
```

### Interfaces and Contracts

#### Kubernetes Container Contract

| Contract | Value / Behavior |
| :-- | :-- |
| Image user | Numeric non-root `10001:10001` (`runAsNonRoot: true` compliant) |
| Listen address | `HOST=0.0.0.0`, `PORT=8787` (overridable by env) |
| Liveness probe | `GET /api/healthz` -> `200` `{ ok: true, status: "alive", mode }` (no DB call, no auth/version header required) |
| Readiness probe | `GET /api/readyz` -> `200` when `assertSchemaReady()` passes and not draining; `503` when draining or DB/schema unavailable |
| Shutdown signal | `SIGTERM` / `SIGINT` -> immediate `/api/readyz` `503`, `@sveltejs/adapter-node` in-flight drain up to `SHUTDOWN_TIMEOUT` (default `30` s), `sveltekit:shutdown` closes `pg.Pool`, exit `0` |
| Structured logs | `stderr` JSONL (`DIFFLAB_LOG=info`, `DIFFLAB_LOG_FORMAT=jsonl`) with GCP Cloud Logging `severity`, `@timestamp`, `message`, `logger`, `request_id`, and flattened fields |
| Request correlation | Preserves safe incoming `x-request-id` (or generates UUID), attaches `request_id` to wide events, echoes `x-request-id` on responses |
| Migration trigger | Run `bun run --cwd libs/difflab-db migrate` as a Kubernetes Job / init container or Compose `migrate` service before starting `web` |

#### Environment Variables

| Environment Variable | Default | Purpose |
| :-- | :-- | :-- |
| `DIFFLAB_MODE` | `cloud` if `DATABASE_URL` is set, else `local` | Selects `cloud` (PostgreSQL, strict auth required) or `local` (SQLite). |
| `DATABASE_URL` | unset | PostgreSQL connection string (`postgres://...`). Required in `cloud` mode. |
| `DIFFLAB_AUTH_PROVIDER` | `oidc` if `OIDC_ISSUER_URL` set, else `token` in `cloud` | Selects `oidc` or `token` in `cloud` mode (`local` is rejected at startup in `cloud` mode). |
| `OIDC_ISSUER_URL`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `SESSION_SECRET` | unset | Generic OIDC discovery, PKCE credentials, and session secret required for `DIFFLAB_AUTH_PROVIDER=oidc`. |
| `DIFFLAB_API_TOKEN` | unset | Bearer token for CLI `/api/*` calls; required when `DIFFLAB_AUTH_PROVIDER=token`. |
| `DIFFLAB_STORAGE_PROVIDER` | `none` | Object storage backend: `s3` (AWS S3, VersityGW, R2), `gcs` (Google Cloud Storage), or `none`. |
| `DIFFLAB_LOG` | `info` (`web`), `warning` (`cli`) | LogTape level threshold (`trace`, `debug`, `info`, `warning`, `error`, `fatal`). |
| `DIFFLAB_LOG_FORMAT` | `jsonl` (`web`), `text` (`cli`) | Log serialization format (`jsonl` for Cloud Logging / container collectors, `text` for CLI). |
| `SHUTDOWN_TIMEOUT` | `30` | Standard `@sveltejs/adapter-node` graceful drain timeout in seconds on `SIGTERM` / `SIGINT`. |
| `HOST` and `PORT` | `0.0.0.0` / `8787` (container) | Bind interface and TCP port for `apps/difflab-web/build/server.js`. |
| `DIFFLAB_SANDBOX_BACKEND` | `legacy` (`connectrpc \| legacy`) | Transition flag selecting dedicated `apps/difflab-sandbox-api` over ConnectRPC (`connectrpc`) or legacy runner hub (`legacy`). |
| `SANDBOX_API_URL`, `SANDBOX_SERVICE_JWT_SECRET`, `SANDBOX_CALLBACK_SIGNING_SECRET` | unset | ConnectRPC endpoint, short-lived HS256 service JWT secret, and `standardwebhooks` callback signing secret shared between `difflab-web` and `difflab-sandbox-api`. |
| `SANDBOX_RUNTIME`, `SANDBOX_NAMESPACE`, `SANDBOX_RUNTIME_CLASS` | `docker` / `difflab-sandboxes` / `gvisor` | Zero-SSH compute driver (`agent-sandbox`, `k8s-job`, or `docker`), Kubernetes namespace, and `RuntimeClassName` for `apps/difflab-sandbox-api`. |
| `DIFFLAB_ALERT_WEBHOOK_URL` | unset | Optional JSON alert webhook receiving canonical failure events (`sandbox.*`, `webhook.*`). |
| `DIFFLAB_WEBHOOK_RETENTION_DAYS` | `30` | Automated advisory-locked retention window for `webhook_deliveries`. |

#### `apps/difflab-sandbox-api` Container Contract

`apps/difflab-sandbox-api` runs as an isolated TypeScript/Bun service exposing ConnectRPC (`sandbox.v1.ExecutionService`, `SandboxService`, `RunnerService`) over dual `h2c` (HTTP/2 cleartext) and HTTP/1.1 on `HOST:PORT` (default `0.0.0.0:8080`), plain HTTP probes `GET /healthz` and `GET /readyz`, graceful `SIGTERM` drain, JSONL wide events with `x-request-id` correlation, and zero SSH into remote sandboxes. Envoy Gateway preview stacks carve out `/api/webhooks/`, `/api/integrations/sandbox/callback`, `/api/healthz`, and `/sandbox.v1.RunnerService/` via `EdgeAuth.PublicPaths`.

## Implementation

### Container Build and Self-Hosting

`apps/difflab-web/Dockerfile` builds the monorepo web bundle with `@sveltejs/adapter-node` and produces a non-root runtime image (`USER 10001:10001`), while `apps/difflab-web` defaults to `DIFFLAB_LOG=info` and `DIFFLAB_LOG_FORMAT=jsonl` in runtime code so container logs emit structured JSONL without hardcoding app env vars in the image. Both the root `docker-compose.yml` (`include: [apps/difflab-web/docker-compose.yml]`) and `apps/difflab-web/docker-compose.yml` launch PostgreSQL 16, Apache-2.0 VersityGW `v1.12.0` (`posix` backend on `:9000` with `/health`), `s3-init`, one-shot `migrate`, optional `dex` OIDC, and `web`.

Run the Compose stack from the repository root with `docker compose up --build` or via `mise run //apps/difflab-web:compose:up` (or `mise run dev:up --docker` to also seed the dev workspace and local runner).

### Structured Cloud Logging

`libs/utils/src/logx.ts` formats JSONL records with both GCP Cloud Logging's `severity` field (`DEBUG`, `INFO`, `WARNING`, `ERROR`, `CRITICAL`) and LogTape's `@timestamp`, `level`, `logger`, `message`, and flattened metadata keys. Because `apps/difflab-web/src/hooks.server.ts` extracts or generates `x-request-id` and wraps each request in `runWithWideEvent`, every request emits one indexed wide-event record with `request_id`, `method`, `path`, `status`, and `duration_ms`.

## References

- System architecture overview: [./index.md](./index.md)
- ADR 0009 (Kubernetes-first deployment and sandbox split): [../../adr/0009-sandbox-connectrpc-service-and-persistence-split/ADR.md](../../adr/0009-sandbox-connectrpc-service-and-persistence-split/ADR.md)
- Environment variables reference: [../environment.md](../environment.md)
- Web application architecture: [./difflab-web/index.md](./difflab-web/index.md)
- Storage architecture: [./difflab-storage/index.md](./difflab-storage/index.md)
