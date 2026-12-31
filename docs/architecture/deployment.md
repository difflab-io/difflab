# Difflab Deployment: software architecture

## Overview

This document defines the 12-factor container deployment contract for Difflab across Kubernetes clusters, self-hosted Docker Compose stacks, and local developer environments. This repository (`difflab-io/difflab`) ships two multi-arch (`linux/amd64`, `linux/arm64`), non-root (`USER 10001:10001`) OCI container images built from `apps/difflab-web/Dockerfile` and published to GitHub Container Registry (`ghcr.io/difflab-io/difflab-web` and `ghcr.io/difflab-io/difflab-sandbox-runner`), plus a self-hosted Docker Compose stack (`docker-compose.yml` -> `apps/difflab-web/docker-compose.yml`) backed by PostgreSQL 15+ and Apache-2.0 VersityGW. `difflab-web` embeds `libs/difflab-sandbox` directly in-process (Kubernetes `k8s-job` and `agent-sandbox` drivers, outbound HTTP POST + SSE wakeup, and `PostgresWakeBus`), so no separate sandbox API sidecar, SSH daemon, or Helm chart is required. Every container image and runtime dependency uses a permissive license (`Apache-2.0`, `MIT`, `BSD`, `ISC`, or `PostgreSQL`); AGPLv3 MinIO is excluded. Hosted SaaS infrastructure stacks live in `cloudvoyant/difflab-io`.

## Requirement

### Functional

- Kubernetes and self-hosted orchestrators check process liveness on `GET /api/healthz` without touching the database and check traffic readiness on `GET /api/readyz` against live database schema readiness (`assertSchemaReady()`), both without caller auth or API version headers.
- Container startup validates configuration, auth mode, database schema readiness, and object storage setup before binding a TCP port, aborting with a nonzero exit code and structured JSONL error log when invalid.
- Sending `SIGTERM` or `SIGINT` flips `GET /api/readyz` to `503`, closes `SandboxEventsBroker` / `WakeBus`, stops accepting new connections, drains in-flight requests within `SHUTDOWN_TIMEOUT`, closes the PostgreSQL pool, and exits `0`.
- `difflab-web` provisions remote sandboxes directly inside a dedicated sandbox namespace (`difflab-sandboxes`) using either zero-CRD `batch/v1` Jobs (`SANDBOX_RUNTIME=k8s-job`) or `kubernetes-sigs/agent-sandbox` `agents.x-k8s.io/v1beta1` Sandboxes (`SANDBOX_RUNTIME=agent-sandbox`), authenticating sandbox runners with ephemeral outbound `SANDBOX_BOOTSTRAP_TOKEN` and per-job `DIFFLAB_SYNC_TOKEN` JWTs over HTTP POST + SSE (zero SSH, zero inbound ports on sandbox pods).
- Self-hosters run the full stack locally with `docker compose up --build` against PostgreSQL 16 (or bring-your-own PostgreSQL 15+ such as Neon, Cloud SQL, RDS, or Supabase) and Apache-2.0 VersityGW (`versity/versitygw:v1.12.0`).

### Non-Functional

- Both OCI images (`difflab-web` and `difflab-sandbox-runner`) run as numeric non-root user `10001:10001` (`runAsNonRoot: true`, `allowPrivilegeEscalation: false`, `capabilities.drop: ["ALL"]`, `seccompProfile: RuntimeDefault`).
- `difflab-sandbox-runner` contains zero `sshd` / `openssh-server` binaries, exposes zero inbound ports, sets `automountServiceAccountToken: false`, and strips control-plane secrets (`DATABASE_URL`, `DATABASE_DIRECT_URL`, `DIRECT_URL`, `OIDC_*`, `SESSION_SECRET`, `DIFFLAB_API_TOKEN`, `DIFFLAB_RUNNER_TOKEN`, `SSH_AUTH_SOCK`) via `filterSandboxContainerEnv`.
- `difflab-web` requires only a namespace-scoped Kubernetes `Role` and `RoleBinding` in `difflab-sandboxes` (zero cluster-wide RBAC permissions and zero required Helm charts).
- Readiness failures sanitize error output so database credentials never appear in HTTP responses.
- Every shipped container image and dependency adheres strictly to permissive licenses (`Apache-2.0`, `MIT`, `BSD`, `ISC`, or `PostgreSQL`).
- Local developer CLI sessions continue working with zero Docker containers via `$DIFFLAB_HOME/local.sqlite`.

## Design

### Components and Responsibilities

```mermaid
flowchart TD
  subgraph OCI["Multi-Arch Non-Root OCI Images (UID 10001:10001)"]
    WebImg["difflab-web (apps/difflab-web/Dockerfile --target web)"]
    RunImg["difflab-sandbox-runner (apps/difflab-web/Dockerfile --target sandbox-runner)"]
  end

  subgraph K8s["1. Kubernetes (difflab-system + difflab-sandboxes)"]
    InitJob["Migration Job / InitContainer (bun run --cwd libs/difflab-db migrate)"] --> PG["BYO PostgreSQL 15+ (DATABASE_URL + optional DATABASE_DIRECT_URL / DIRECT_URL)"]
    WebImg --> WebPod["difflab-web Deployment (difflab-system, /api/healthz, /api/readyz)"]
    WebPod -->|"pg queries"| PG
    WebPod -->|"LISTEN/NOTIFY WakeBus"| PG
    WebPod -->|"S3 / GCS presigned sync"| Obj["S3 / VersityGW / R2 / GCS"]
    WebPod -->|"Namespace-scoped Role on difflab-sandboxes"| K8sAPI["Kubernetes API"]
    K8sAPI -->|"SANDBOX_RUNTIME=k8s-job"| JobPod["batch/v1 Job Pod (RunImg, --once, zero SSH)"]
    K8sAPI -->|"SANDBOX_RUNTIME=agent-sandbox"| AsbPod["agents.x-k8s.io/v1beta1 Sandbox + Workspace PVC (RunImg, zero SSH)"]
    JobPod -.->|"Outbound HTTP POST + SSE (SANDBOX_BOOTSTRAP_TOKEN / DIFFLAB_SYNC_TOKEN)"| WebPod
    AsbPod -.->|"Outbound HTTP POST + SSE (SANDBOX_BOOTSTRAP_TOKEN / DIFFLAB_SYNC_TOKEN)"| WebPod
  end

  subgraph Compose["2. Self-Hosted Docker Compose (docker-compose.yml)"]
    WebImg --> DCWeb["web (difflab-web:local, :4878)"]
    RunImg -.->|"--profile sandbox-runner"| DCRun["sandbox-runner (optional remote runner)"]
    DCWeb --> PG16["postgres:16-alpine (or BYO Postgres 15+)"]
    DCWeb --> VGW["versity/versitygw:v1.12.0 (Apache-2.0 S3 :9000)"]
    DCWeb --> Dex["dexidp/dex:v2.41.1 (Apache-2.0 OIDC :5556)"]
  end
```

- `apps/difflab-web/Dockerfile` builds two multi-arch non-root (`USER 10001:10001`) targets:
  - `web` (default target): SvelteKit + Hono production server (`apps/difflab-web/build/server.js`) exposing port `8787`, `/api/healthz` `HEALTHCHECK`, JSONL wide-event logs, and in-process `libs/difflab-sandbox` Kubernetes orchestration.
  - `sandbox-runner` (aliased as `remote-runner`): Debian Slim (`oven/bun:1.4.2-slim`, `glibc`) runner bundling `/app/difflab-cli/index.js` (`/usr/local/bin/difflab`), preinstalled `mise` (`/usr/local/bin/mise`), `curl`, `git`, `bash`, `tmux`, `tar`, `xz-utils`, `ca-certificates`, and world-readable `/usr/local/bun` `@earendil-works/pi-coding-agent`, running as numeric non-root `10001:10001` with writable `/home/difflab` and `/workspace`, non-interactive `mise` bootstrap defaults (`HOME=/home/difflab`, `PATH="/home/difflab/.local/share/mise/shims:/home/difflab/.local/bin:${PATH}"`, `MISE_YES=1`, `MISE_TRUSTED_CONFIG_PATHS=/workspace`, plus `/etc/profile.d/difflab-mise.sh` for login shells), zero `EXPOSE`, and zero `sshd`.
- `apps/difflab-web/src/hooks.server.ts` configures JSONL logging (`DIFFLAB_LOG=info`, `DIFFLAB_LOG_FORMAT=jsonl`), executes `ensureWebStartupReady()` before port binding, composes `loggingHook` and `authHook`, and hooks `sveltekit:shutdown` to close the database pool on `SIGTERM`/`SIGINT`.
- `apps/difflab-web/src/server.ts` wraps `@sveltejs/adapter-node` with background lease/outbox/retention sweepers and closes `SandboxEventsBroker` cleanly on `SIGTERM`/`SIGINT`.
- `apps/difflab-web/src/lib/server/api/routes/health.ts` serves unauthenticated, version-independent `GET /api/healthz` and `GET /api/readyz` routes before auth and version middleware.
- `libs/difflab-sandbox/src/drivers/k8s-job.ts` and `libs/difflab-sandbox/src/drivers/agent-sandbox.ts` provide the two Kubernetes `SandboxRuntime` drivers (`createK8sJobSandboxRuntime` and `createAgentSandboxRuntime` targeting `agents.x-k8s.io/v1beta1`) over shared `k8s-client.ts` Bun-aware in-cluster TLS (`createBunAwareK8sClient`), `filterSandboxContainerEnv`, non-root `10001:10001` securityContext, `automountServiceAccountToken: false`, `operatingMode: Running|Suspended` merge patches, and `shutdownTime` + `shutdownPolicy: Delete` idle TTL garbage collection.
- Root `docker-compose.yml` includes `apps/difflab-web/docker-compose.yml`, running `postgres:16-alpine`, `migrate`, Apache-2.0 `versity/versitygw:v1.12.0`, `s3-init`, `dex`, `web`, and optional `sandbox-runner` (`--profile sandbox-runner`).

### Data and Control Flow

#### Startup, Probes, and Graceful Shutdown

```mermaid
sequenceDiagram
  participant K8s as "Kubelet / Docker"
  participant Web as "difflab-web (UID 10001)"
  participant PG as "PostgreSQL 15+"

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
  Web->>Web: Close SandboxEventsBroker (WakeBus), stop new accepts, drain in-flight requests
  Web->>PG: Close pg.Pool (runtime.close)
  Web-->>K8s: Log difflab-web.shutdown.completed (JSONL) + exit 0
```

#### Zero-SSH Kubernetes Sandbox Dispatch (`k8s-job` and `agent-sandbox`)

```mermaid
sequenceDiagram
  participant Caller as "User / Webhook / CLI"
  participant Web as "difflab-web (difflab-system)"
  participant K8s as "Kubernetes API (difflab-sandboxes)"
  participant Pod as "difflab-sandbox-runner (UID 10001, zero SSH)"

  Caller->>Web: POST /api/sandboxes/dispatch (executionTarget=remote)
  Web->>Web: Mint scoped SANDBOX_BOOTSTRAP_TOKEN JWT & filter control-plane env
  Web->>K8s: Create batch/v1 Job OR agents.x-k8s.io/v1beta1 Sandbox (PVC + shutdownTime)
  Web-->>Caller: 202 { job, routing }
  Pod->>Web: Outbound POST /api/sandboxes/runners/register + GET /runners/stream (SSE)
  Pod->>Web: POST /api/sandboxes/runners/:id/claim -> receives leaseToken + per-job syncToken
  Pod->>Web: Execute flow -> phase-boundary difflab sync (DIFFLAB_SYNC_TOKEN) -> POST /complete or /fail (logTail)
  Web->>Web: Record flow_runs + model usage + publish SSE flow.completed
```

### Interfaces and Contracts

#### Published GHCR Images and Tag Policy

Official multi-arch (`linux/amd64`, `linux/arm64`) OCI images are published to GitHub Container Registry for every stable release and `[publish-rc]` prerelease build:

```bash
# Pull the latest stable images
docker pull ghcr.io/difflab-io/difflab-web:latest
docker pull ghcr.io/difflab-io/difflab-sandbox-runner:latest

# Or pin to a specific SemVer release (recommended for production Kubernetes)
docker pull ghcr.io/difflab-io/difflab-web:0.31.0
docker pull ghcr.io/difflab-io/difflab-sandbox-runner:0.31.0
```

| Channel | Trigger | Tags Published (per image) | Notes |
| :-- | :-- | :-- | :-- |
| Stable (`publish`) | Push to `main` after `publish-release` succeeds (`.github/workflows/on-merge.yml`) | `<major>.<minor>.<patch>`, `<major>.<minor>`, `<major>`, `latest` | Matches Premise `floating_major_tags` semantics (for example `0.31.0`, `0.31`, `0`, `latest`). |
| Release Candidate (`publish:rc`) | Non-`main` branch push marked `[publish-rc]` after `publish-release` succeeds (`.github/workflows/on-commit.yml`) | `<major>.<minor>.<patch>-<prerelease>`, `rc` | Never moves `latest`, `<major>`, or `<major>.<minor>`. Pull requests never push images. |

Every published manifest includes standard OCI metadata labels (`org.opencontainers.image.source`, `org.opencontainers.image.licenses`, `org.opencontainers.image.version`, `org.opencontainers.image.revision`, and `org.opencontainers.image.created`) and embeds `PREMISE_PACKAGE_VERSION` into `difflab-sandbox-runner`.

#### Kubernetes Container Contract

| Contract | `difflab-web` | `difflab-sandbox-runner` |
| :-- | :-- | :-- |
| Published GHCR image | `ghcr.io/difflab-io/difflab-web` (`linux/amd64`, `linux/arm64`) | `ghcr.io/difflab-io/difflab-sandbox-runner` (`linux/amd64`, `linux/arm64`) |
| Build command | `docker buildx build --platform linux/amd64,linux/arm64 --target web -f apps/difflab-web/Dockerfile .` | `docker buildx build --platform linux/amd64,linux/arm64 --target sandbox-runner -f apps/difflab-web/Dockerfile .` |
| Base userspace | `oven/bun:1.4.2-alpine` (`musl`) | `oven/bun:1.4.2-slim` (Debian Slim `glibc`) for native `mise`-managed prebuilt binaries |
| Bootstrap defaults | N/A | Preinstalled `mise` + `curl`, `git`, `bash`, `tmux`, `tar`, `xz-utils`, `ca-certificates`; `HOME=/home/difflab`, `PATH="/home/difflab/.local/share/mise/shims:/home/difflab/.local/bin:${PATH}"`, `MISE_YES=1`, `MISE_TRUSTED_CONFIG_PATHS=/workspace` |
| Image user | Numeric non-root `10001:10001` (`runAsNonRoot: true`) | Numeric non-root `10001:10001` (`runAsNonRoot: true`) |
| Exposed ports | `8787` (`HOST=0.0.0.0`, `PORT=8787`) | None (strictly zero inbound ports, zero `sshd`) |
| Liveness probe | `GET /api/healthz` -> `200` `{ ok: true, status: "alive", mode }` | Process exit status (`--once` for `k8s-job`; managed by `agent-sandbox` controller) |
| Readiness probe | `GET /api/readyz` -> `200` when `assertSchemaReady()` passes and not draining; `503` otherwise | Outbound `/api/sandboxes/runners/register` + `/heartbeat` presence lease |
| ServiceAccount token | Mounted only for namespace-scoped `Role` on `difflab-sandboxes` | `automountServiceAccountToken: false` (zero K8s API access) |
| Shutdown signal | `SIGTERM` / `SIGINT` -> `/api/readyz` `503`, close `WakeBus`, drain up to `SHUTDOWN_TIMEOUT` (default `30` s), close `pg.Pool`, exit `0` | `SIGTERM` / `SIGINT` -> disconnect runner cleanly, drain or terminate active job, exit cleanly |
| Structured logs | `stderr` JSONL (`DIFFLAB_LOG=info`, `DIFFLAB_LOG_FORMAT=jsonl`) with `severity` and `request_id` | `stderr` JSONL (`DIFFLAB_LOG=info`, `DIFFLAB_LOG_FORMAT=jsonl`) |
| Migration trigger | Run `bun run --cwd libs/difflab-db migrate` as a Kubernetes Job or `initContainer` before starting `difflab-web` | Not applicable (zero database access) |
| Deployment tooling | Plain Kubernetes manifests, Kustomize, OpenBase, or custom Helm (zero required Helm charts) | Scheduled dynamically by `difflab-web` into `SANDBOX_NAMESPACE` |

#### Migration Init-Container / Job Snippet

Run schema migrations explicitly before starting or rolling `difflab-web` pods (`difflab-web` never runs PostgreSQL migrations on startup):

```yaml
initContainers:
  - name: migrate
    image: ghcr.io/difflab-io/difflab-web:latest
    command: ['bun', 'run', '--cwd', 'libs/difflab-db', 'migrate']
    env:
      - name: DATABASE_URL
        valueFrom:
          secretKeyRef:
            name: difflab-secrets
            key: DATABASE_URL
    securityContext:
      runAsNonRoot: true
      runAsUser: 10001
      runAsGroup: 10001
      allowPrivilegeEscalation: false
      capabilities:
        drop: ['ALL']
```

#### Minimal Namespace-Scoped Kubernetes RBAC (`difflab-sandboxes` only)

Grant `difflab-web`'s `ServiceAccount` (`difflab-web` in `difflab-system`) **only** a namespace-scoped `Role` and `RoleBinding` in `difflab-sandboxes`. Never grant cluster-wide permissions or secret-read permissions:

```yaml
apiVersion: v1
kind: ServiceAccount
metadata:
  name: difflab-web
  namespace: difflab-system
---
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: difflab-sandbox-manager
  namespace: difflab-sandboxes
rules:
  - apiGroups: ['batch']
    resources: ['jobs']
    verbs: ['create', 'get', 'list', 'watch', 'delete']
  - apiGroups: ['agents.x-k8s.io']
    resources: ['sandboxes']
    verbs: ['create', 'get', 'list', 'watch', 'patch', 'delete']
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: difflab-sandbox-manager
  namespace: difflab-sandboxes
subjects:
  - kind: ServiceAccount
    name: difflab-web
    namespace: difflab-system
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: Role
  name: difflab-sandbox-manager
```

#### Environment Variables

| Environment Variable | Default | Purpose |
| :-- | :-- | :-- |
| `DIFFLAB_MODE` | `cloud` if `DATABASE_URL` is set, else `local` | Selects `cloud` (PostgreSQL, strict auth required) or `local` (SQLite). |
| `DATABASE_URL` | unset | PostgreSQL 15+ connection string (`postgres://...`). Required in `cloud` mode and BYO Postgres deployments (Neon, Cloud SQL, RDS, Supabase). |
| `DATABASE_DIRECT_URL` / `DIRECT_URL` | falls back to `DATABASE_URL` | Optional non-pooled PostgreSQL URL for dedicated `PostgresWakeBus` `LISTEN`/`NOTIFY` connections when `DATABASE_URL` routes through PgBouncer or Neon `-pooler` (resolved as `DATABASE_DIRECT_URL ?? DIRECT_URL ?? DATABASE_URL`; works zero-config with OpenBase `neon.Database.Link()`). |
| `DIFFLAB_API_URL` | `DIFFLAB_PUBLIC_URL` | Internal cluster URL (for example `http://difflab-web.difflab-system.svc.cluster.local:8787`) injected into Kubernetes sandbox pods so runners connect over cluster DNS without leaving the VPC. |
| `SANDBOX_RUNTIME` | unset | Remote Kubernetes compute driver: `k8s-job` (zero-CRD `batch/v1` Jobs) or `agent-sandbox` (`kubernetes-sigs/agent-sandbox` `agents.x-k8s.io/v1beta1`). Leave unset when remote Kubernetes sandboxes are disabled. |
| `SANDBOX_NAMESPACE` | `difflab-sandboxes` | Target Kubernetes namespace where `difflab-web` creates sandbox Jobs or `Sandbox` CRs. |
| `SANDBOX_DEFAULT_IMAGE` | `ghcr.io/difflab-io/difflab-sandbox-runner:latest` | Default non-root runner OCI image launched for `k8s-job` and `agent-sandbox` workloads. |
| `SANDBOX_IMAGE_PULL_POLICY` | `IfNotPresent` | Kubernetes `imagePullPolicy` (`Always`, `IfNotPresent`, or `Never`) for sandbox pods. |
| `SANDBOX_RUNTIME_CLASS` | `default` (`k8s-job`), `gvisor` (`agent-sandbox`) | Optional Kubernetes `runtimeClassName` (for example `gvisor`, `kata`, or `default` on `kind`). |
| `SANDBOX_WORKSPACE_STORAGE_SIZE` | `1Gi` | Persistent workspace PVC request size for `agent-sandbox` `volumeClaimTemplates`. |
| `SANDBOX_IDLE_TTL_SECONDS` | unset | Optional idle TTL in seconds written to `agent-sandbox` `spec.shutdownTime` with `shutdownPolicy: Delete` for native controller garbage collection. |
| `SANDBOX_RUNNER_JWT_SECRET` | `SESSION_SECRET` | Dedicated signing secret for scoped `SANDBOX_BOOTSTRAP_TOKEN` and per-job `DIFFLAB_SYNC_TOKEN` JWTs. |
| `DIFFLAB_AUTH_PROVIDER` | `oidc` if `OIDC_ISSUER_URL` set, else `token` in `cloud` | Selects `oidc` or `token` in `cloud` mode (`local` is rejected at startup in `cloud` mode). |
| `OIDC_ISSUER_URL`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `SESSION_SECRET` | unset | Generic OIDC discovery, PKCE credentials, and session secret required for `DIFFLAB_AUTH_PROVIDER=oidc`. |
| `DIFFLAB_API_TOKEN` | unset | Bearer token for CLI `/api/*` calls; required when `DIFFLAB_AUTH_PROVIDER=token`. |
| `DIFFLAB_STORAGE_PROVIDER` | `none` | Object storage backend: `s3` (AWS S3, VersityGW, R2), `gcs` (Google Cloud Storage), or `none`. |
| `DIFFLAB_LOG` | `info` (`web`), `warning` (`cli`) | LogTape level threshold (`trace`, `debug`, `info`, `warning`, `error`, `fatal`). |
| `DIFFLAB_LOG_FORMAT` | `jsonl` (`web`), `text` (`cli`) | Log serialization format (`jsonl` for Cloud Logging / container collectors, `text` for CLI). |
| `SHUTDOWN_TIMEOUT` | `30` | Standard `@sveltejs/adapter-node` graceful drain timeout in seconds on `SIGTERM` / `SIGINT`. |
| `HOST` and `PORT` | `0.0.0.0` / `8787` (container) | Bind interface and TCP port for `apps/difflab-web/build/server.js`. |

#### Permissive License Inventory

| Component | Image / Package | License |
| :-- | :-- | :-- |
| Difflab Web & Sandbox Runner | `apps/difflab-web/Dockerfile` (`web`, `sandbox-runner`) | `Apache-2.0` |
| Bun Runtime Base (`web`) | `oven/bun:1.4.2-alpine` | `MIT` |
| Bun Runtime Base (`sandbox-runner`) | `oven/bun:1.4.2-slim` (Debian Slim `glibc`) | `MIT` |
| Sandbox Toolchain Manager | `mise` (`jdx/mise`) | `MIT` |
| PostgreSQL | `postgres:16-alpine` (or BYO PostgreSQL 15+) | `PostgreSQL` |
| S3 Object Storage Gateway | `versity/versitygw:v1.12.0` | `Apache-2.0` |
| Local OIDC Provider | `ghcr.io/dexidp/dex:v2.41.1` | `Apache-2.0` |
| Kubernetes Sandbox Controller | `kubernetes-sigs/agent-sandbox` `v1.0.15` | `Apache-2.0` |
| Kubernetes Node Client | `@kubernetes/client-node` | `Apache-2.0` |

## Implementation

### Container Build, Publishing, and Self-Hosting

`apps/difflab-web/Dockerfile` builds `difflab-web` (`--target web`, Alpine) and `difflab-sandbox-runner` (`--target sandbox-runner`, Debian Slim `glibc` with preinstalled `mise` and non-interactive bootstrap env defaults) as non-root (`USER 10001:10001`) OCI images. Premise lifecycle tasks `[tasks.publish]` and `[tasks."publish:rc"]` in `apps/difflab-web/mise.toml` own tag derivation, SemVer validation, OCI metadata labeling, and multi-arch `docker buildx build --push` execution. Thin `publish-containers` jobs in `.github/workflows/on-merge.yml` (stable) and `.github/workflows/on-commit.yml` (RC, gated on `publish_rc == 'true'` and `push` events) authenticate to GHCR with `GITHUB_TOKEN` (`packages: write`) and invoke those hooks until native Premise OCI publishing lands (`CLO-304`).

Preview exact tag derivation and Buildx commands locally without pushing using Premise's template test mode:

```bash
PREMISE_TEMPLATE_TEST=1 PREMISE_PUBLISH_VERSION=v0.31.0 mise run //apps/difflab-web:publish
PREMISE_TEMPLATE_TEST=1 PREMISE_PUBLISH_VERSION=v0.31.1-rc.1 mise run //apps/difflab-web:publish:rc
```

Verify `difflab-sandbox-runner`'s non-root UID, zero `sshd`, `glibc` userspace, and non-interactive `mise install` against `/workspace/mise.toml` alongside both Kubernetes drivers with `DIFFLAB_E2E_KIND=1 mise run e2e:kind`. Both the root `docker-compose.yml` (`include: [apps/difflab-web/docker-compose.yml]`) and `apps/difflab-web/docker-compose.yml` launch PostgreSQL 16, Apache-2.0 VersityGW `v1.12.0` (`posix` backend on `:9000` with `/health`), `s3-init`, one-shot `migrate`, optional `dex` OIDC, `web`, and optional `sandbox-runner` (`--profile sandbox-runner`).

To connect Docker Compose to a bring-your-own PostgreSQL 15+ database (such as Neon, Cloud SQL, or RDS), override `DATABASE_URL` and optionally `DATABASE_DIRECT_URL` (or `DIRECT_URL`, auto-injected by OpenBase Neon Links; falls back to `DATABASE_URL`). Run the Compose stack from the repository root with `docker compose up --build` or via `mise run //apps/difflab-web:compose:up`.

### Automated `kind` End-to-End Verification

`e2e/web/k8s-kind.spec.ts` (`mise run e2e:kind`) boots a real local `kind` cluster, installs `kubernetes-sigs/agent-sandbox` `v1.0.15`, deploys `difflab-web` with its namespace-scoped `Role` on `difflab-sandboxes`, PostgreSQL 16, Apache-2.0 VersityGW, and Dex OIDC, and proves both remote Kubernetes drivers end to end directly against `difflab-web`:

1. Zero-CRD `k8s-job`: non-root UID `10001`, control-plane secret stripping, non-zero exit with `flow_runs.log_tail` persistence, and mid-run `POST /api/sandboxes/dispatch/:id/cancel` deleting the Job and Pod.
2. `kubernetes-sigs/agent-sandbox` (`agents.x-k8s.io/v1beta1`): workspace PVC persisting across hibernate (`operatingMode: Suspended`) -> resume (`operatingMode: Running`), phase-boundary `difflab sync` uploading artifacts to `difflab-web` and VersityGW, mid-run cancel, and automatic idle TTL garbage collection via `shutdownTime` + `shutdownPolicy: Delete`.
3. Optional real live LLM run (`DIFFLAB_E2E_KIND=1 DIFFLAB_E2E_LIVE_LLM=1 mise run e2e:kind`) executing `pi` inside a `kind` sandbox pod, recording non-zero token usage and cost in `flow_runs` and `Metrics`, and verifying authenticated Playwright UI screenshots across `Flows`, `Sandboxes`, `Metrics -> Analytics`, and `Metrics -> Data`.
4. Post-teardown `kubectl` zero-orphan verification confirming `0` Jobs, `0` Pods, `0` Sandboxes, and `0` PVCs remain in `difflab-sandboxes`.

### Structured Cloud Logging

`libs/utils/src/logx.ts` formats JSONL records with both GCP Cloud Logging's `severity` field (`DEBUG`, `INFO`, `WARNING`, `ERROR`, `CRITICAL`) and LogTape's `@timestamp`, `level`, `logger`, `message`, and flattened metadata keys. Because `apps/difflab-web/src/hooks.server.ts` extracts or generates `x-request-id` and wraps each request in `runWithWideEvent`, every request emits one indexed wide-event record with `request_id`, `method`, `path`, `status`, and `duration_ms`.

## References

- System architecture overview: [./index.md](./index.md)
- ADR 0009 (Kubernetes-first deployment and sandbox split): [../../adr/0009-sandbox-connectrpc-service-and-persistence-split/ADR.md](../../adr/0009-sandbox-connectrpc-service-and-persistence-split/ADR.md)
- Environment variables reference: [../environment.md](../environment.md)
- Web application architecture: [./difflab-web/index.md](./difflab-web/index.md)
- Storage architecture: [./difflab-storage/index.md](./difflab-storage/index.md)
