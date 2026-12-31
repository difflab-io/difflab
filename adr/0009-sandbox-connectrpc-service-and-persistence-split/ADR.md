---
title: 'Dedicated TypeScript ConnectRPC sandbox service, single difflab-db with OIDC decoupling, and Kubernetes-first deployment'
status: proposed
deciders: 'Difflab maintainers'
date: '2026-12-28'
---

# Dedicated TypeScript ConnectRPC sandbox service, single difflab-db with OIDC decoupling, and Kubernetes-first deployment

## Context and Problem Statement

Difflab mixes product workflows (plans, reviews, flows, metrics, and UI) with cloud-specific hosting and legacy sandbox code.

```mermaid
flowchart TD
  subgraph Client["Client"]
    Browser["Web Browser"]
    CLI["apps/difflab-cli"]
  end

  subgraph LegacyWeb["Legacy apps/difflab-web"]
    Vercel["Vercel SSR Adapter"]
    DualDB["Mixed PG + SQLite"]
    RunHub["Embedded Runner Hub + SSH CA"]
  end

  subgraph LegacyInfra["Legacy Cloud Infra"]
    CloudRun["Cloud Run WS Proxy"]
    GCE["GCE VM Templates"]
  end

  Browser -->|"HTTPS"| Vercel
  CLI -->|"Embedded local web server"| DualDB
  Vercel -->|"SQL (dual dialect)"| DualDB
  Vercel -->|"WS proxy hop"| CloudRun
  CloudRun -->|"VM lifecycle + SSH CA"| GCE
  RunHub -->|"Provision VMs"| GCE
```

This coupling creates three problems:

1. Hosted `difflab-web` depends on Vercel (`@sveltejs/adapter-vercel`), a Cloud Run proxy, and GCE virtual machines (`libs/difflab-gce-sandbox-provider`). Enterprise teams cannot deploy this stack on their own Kubernetes clusters.
2. `apps/difflab-web` contains runner WebSockets, job queues, compute SDKs, and SSH certificate logic. The web app cannot scale or change independently from sandbox execution.
3. OIDC logins previously coupled `users.id` to UUID-formatted IdP `sub` values and lacked verified-email re-linking, making future IdP cutover risky. Meanwhile, `difflab-sandbox-api` and hosted Kubernetes deployments strictly require PostgreSQL while `difflab server up` (`DIFFLAB_MODE=local`) and offline `difflab-cli` continue using SQLite (`local.sqlite`).

If Difflab keeps this structure, every new feature carries dual-database overhead and vendor lock-in.

## Decision Drivers

- Keep `difflab-io/difflab` self-contained in one repository and one CLI binary (`difflab-cli`).
- Move sandbox lifecycle, job queueing, and outbound runner streams into a dedicated TypeScript and Bun ConnectRPC service (`apps/difflab-sandbox-api`) behind `proto/sandbox/v1/*.proto`.
- Remove SSH access to remote sandboxes completely. Operators monitor runs through phase-boundary `difflab sync` logs, status updates, and cancel commands instead of `sshd` or SSH certificates.
- Keep a single `libs/difflab-db` package supporting both PostgreSQL (cloud, Docker Compose, Kubernetes, and `apps/difflab-sandbox-api`) and zero-Docker local SQLite (`difflab server up`, offline CLI, MCP, and `difflab sync`) without duplicating Kysely queries across two DB packages or breaking existing `0001..0019` migrations. Decouple internal `users.id` UUIDs from OIDC `(oidc_issuer, oidc_sub)` via `user_oidc_identities`.
- Ship standard OCI containers (`difflab-web` and `difflab-sandbox-api`), `docker-compose.yml`, and Kubernetes deployment docs. Do not maintain Vercel adapters or Helm charts.
- Use only permissive licenses (`Apache-2.0`, `MIT`, `BSD`, `ISC`, or `PostgreSQL`). Replace AGPLv3 MinIO with Apache-2.0 VersityGW in local Docker Compose.

## Considered Options

### Axis 1: Sandbox Service Ownership and Language

```mermaid
flowchart TD
  Axis1["Axis 1: Sandbox Service Boundary"]
  Axis1 -->|"Chosen: isolated RPC in monorepo"| Opt1A["Dedicated TS/Bun ConnectRPC Service"]
  Axis1 -->|"Rejected: cross-repo lockstep"| Opt1B["External Repo Go Service"]
  Axis1 -->|"Rejected: couples RBAC to web UI"| Opt1C["Embedded Inside difflab-web"]
```

#### Option 1A: Dedicated TypeScript and Bun ConnectRPC Service in `difflab-io/difflab` (Chosen)

Build `apps/difflab-sandbox-api` inside `difflab-io/difflab` behind a Protobuf contract (`proto/sandbox/v1/*.proto`). Give it isolated Postgres tables and three runtime drivers in `libs/sandbox`: `agent-sandbox` (Kubernetes sandbox custom resources with gVisor or Kata), `k8s-job` (standard Kubernetes Jobs with no cluster-admin CRDs), and `docker` (shared with `difflab sandbox up --sandbox=docker`). Connect `difflab-web` behind a temporary flag (`DIFFLAB_SANDBOX_BACKEND=connectrpc|legacy`) until parity passes, then delete GCE, legacy runner hub, and SSH certificate code.

##### Pros

- Keeps Difflab self-contained in one repository and one CLI binary.
- Creates a strict Protobuf boundary so a future team can extract or rewrite the sandbox service without changing `difflab-web` or `difflab-cli`.
- Removes Kubernetes permissions, runner streams, and SSH certificates from `difflab-web`.

##### Cons

- Adds a second Bun container (`difflab-sandbox-api`) that uses roughly 80 to 120 MB of memory per pod.

#### Option 1B: Separate External Repository in Go

##### Pros

- Uses native Go Kubernetes clients and less memory per pod.

##### Cons

- Requires cross-repository releases, SDK publishing, and a second CLI binary before a standalone product exists.

#### Option 1C: Keep Sandbox Logic Inside `difflab-web`

##### Pros

- Ships only one server container.

##### Cons

- Keeps cluster permissions and runner connections coupled to the web UI process.

### Axis 2: Database Packaging (Single `libs/difflab-db` vs. Split Packages)

#### Option 2A: Split into Postgres-Only `libs/difflab-db` and SQLite-Only `libs/difflab-db-sqlite` (Rejected)

Move `bun:sqlite` out of `libs/difflab-db` into a separate package (`libs/difflab-db-sqlite` / `libs/difflab-db-local`).

##### Pros

- Eliminates dynamic `bun:sqlite` loading inside `libs/difflab-db`.

##### Cons

- Because zero-Docker local `difflab server up` (`DIFFLAB_MODE=local`) stays supported, splitting DB packages duplicates ~1,500 lines of Kysely queries and risks breaking existing `0001..0019` migrations without enough architectural payoff.

#### Option 2B: Keep Single `libs/difflab-db` Package + Postgres-Only Cloud/Sandbox Tables (Chosen)

Keep one `libs/difflab-db` package with existing `0001..0019` migrations (`defineSharedMigration` / `defineCloudMigration`) intact so zero existing SQLite or PostgreSQL databases break. Keep zero-Docker `difflab server up` (`DIFFLAB_MODE=local`) and offline `difflab-cli` working against `$DIFFLAB_HOME/local.sqlite`, while scoping new cloud-only tables (`user_oidc_identities`, `execution_runners`, `execution_sandboxes`, `execution_jobs`, and ADR 0010 webhook outbox columns) strictly to PostgreSQL via `defineCloudMigration`.

##### Pros

- Zero query duplication and zero breaking migration changes for existing local or cloud stores.
- Preserves zero-Docker `difflab server up` and offline CLI/MCP workflows while keeping `apps/difflab-sandbox-api` and hosted Kubernetes deployments strictly PostgreSQL-only.

##### Cons

- Keeps lightweight `db.dialect` guards where cloud-only Postgres tables are accessed.

### Axis 3: Deployment Packaging

#### Option 3A: Standard OCI Containers, `docker-compose.yml`, and Kubernetes Docs (Chosen)

Build `apps/difflab-web` with `@sveltejs/adapter-node` only. Ship non-root OCI containers for `difflab-web` and `difflab-sandbox-api` with `/healthz`, `/readyz`, and graceful `SIGTERM` shutdown. Provide `docker-compose.yml` for local self-hosting and short Kubernetes contract docs for enterprise clusters. Deploy hosted SaaS (`cloudvoyant/difflab-io`) with OpenBase Kubernetes primitives (`Cluster`, `Service`, and `SandboxPool`).

##### Pros

- Runs the same container images across Docker Compose, enterprise Kubernetes, and hosted SaaS.
- Lets enterprise platform teams plug containers into Terraform, Pulumi, Kustomize, or ArgoCD without fighting custom Helm charts.
- Removes Vercel limits, split WebSocket proxies, and Helm maintenance.

##### Cons

- Drops Vercel serverless hosting and defers an official Helm chart.

#### Option 3B: Keep Both Vercel and Official Helm Charts

##### Pros

- Supports Vercel hosting and `helm install`.

##### Cons

- Keeps Vercel WebSocket limits and duplicates deployment logic across Vercel, Pulumi, and Helm.

## Decision Outcome

Difflab adopts options 1A, 2B, and 3A. Difflab becomes a container-first Kubernetes platform with an isolated ConnectRPC sandbox service (`apps/difflab-sandbox-api`), a single unified `libs/difflab-db` package (PostgreSQL for cloud/Compose/sandbox-api plus zero-Docker SQLite for `difflab server up` and offline CLI), decoupled OIDC identities (`user_oidc_identities`), and an offline-capable CLI (`difflab-cli`) that also runs local workstation runners (`difflab sandbox up --sandbox=host|docker`).

### 1. Target Architecture and Package Boundaries

```mermaid
flowchart TD
  subgraph Client["Client"]
    Browser["Web Browser"]
    CLI["difflab-cli"]
    LocalRunner["Local Runner"]
  end

  subgraph Services["Services"]
    Web["difflab-web"]
    SandboxAPI["difflab-sandbox-api"]
    Web -->|"ConnectRPC sandbox.v1 (JWT)"| SandboxAPI
    SandboxAPI -->|"standardwebhooks callbacks"| Web
  end

  subgraph Infra["Infra"]
    K8sPlatform["OpenBase K8s / Envoy / Knative"]
    SandboxCompute["Sandbox Compute (gVisor / k8s-job / Docker)"]
    SelfHostedData["Self-Hosted Postgres + VersityGW"]
  end

  subgraph ThirdParty["3rd-Party SaaS"]
    Neon["Neon Postgres"]
    GCS["GCP Cloud Storage"]
    OIDC["Kinde / OIDC IdP"]
    Integrations["GitHub, Linear & OpenRouter"]
  end

  Browser -->|"HTTPS + SSE (OIDC)"| Web
  CLI -->|"HTTPS difflab sync"| Web
  LocalRunner -->|"Outbound ConnectRPC (h2c / HTTP/1.1)"| SandboxAPI

  Web -->|"OCI container + Gateway API"| K8sPlatform
  SandboxAPI -->|"OCI container + h2c route"| K8sPlatform
  SandboxAPI -->|"K8s CRD / Batch / Docker API (no SSH)"| SandboxCompute
  Web -->|"pg + S3 API (local / BYO)"| SelfHostedData
  SandboxAPI -->|"pg job queue & wakeups"| SelfHostedData

  Web -->|"pg TLS (hosted SaaS)"| Neon
  SandboxAPI -->|"pg TLS (hosted SaaS)"| Neon
  Web -->|"Workload Identity GCS API"| GCS
  Web -->|"OIDC OAuth2"| OIDC
  Web <-->|"Signed webhooks / REST"| Integrations
  SandboxCompute -->|"HTTPS LLM inference"| Integrations
```

#### Package Composition (`difflab-io/difflab`)

```mermaid
flowchart TD
  subgraph Apps["Apps"]
    Web["apps/difflab-web"]
    SandboxAPI["apps/difflab-sandbox-api"]
    CLI["apps/difflab-cli"]
  end

  subgraph Contracts["Contracts and Libraries"]
    Proto["proto/sandbox/v1"]
    SandboxLib["libs/sandbox"]
    DB["libs/difflab-db (Postgres + local SQLite)"]
  end

  Web -->|"ConnectRPC client"| Proto
  Web -->|"Postgres (cloud) / SQLite (local)"| DB
  SandboxAPI -->|"implements"| Proto
  SandboxAPI -->|"agent-sandbox, k8s-job, docker"| SandboxLib
  SandboxAPI -->|"sandbox tables (Postgres)"| DB
  CLI -->|"outbound runner"| Proto
  CLI -->|"local docker driver"| SandboxLib
  CLI -->|"offline store (SQLite)"| DB
```

Removed from `difflab-io/difflab`: `libs/difflab-gce-sandbox-provider`, `@sveltejs/adapter-vercel`, legacy runner hub, and SSH User CA. Self-hosting ships via `docker-compose.yml` (Postgres and VersityGW) and `docs/architecture/deployment.md`, while zero-Docker local `difflab server up` stays supported against `$DIFFLAB_HOME/local.sqlite`.

### 2. Data Model and Storage Split

#### What Is Stored Where

```mermaid
flowchart TD
  subgraph Clients["Writers"]
    CLI["difflab-cli"]
    Web["difflab-web"]
    SandboxAPI["difflab-sandbox-api"]
    Pod["Remote Sandbox Pod"]
  end

  subgraph LocalStore["Local Machine"]
    RepoFS["Repo .difflab/ Files"]
    CLISQLite["libs/difflab-db (local.sqlite)"]
  end

  subgraph SharedStore["Server & Cluster Storage"]
    CorePG["Postgres: Core Web Tables"]
    SandboxPG["Postgres: Isolated Sandbox Tables"]
    ObjStore["Object Storage (S3 / GCS / R2 / VersityGW)"]
    PVC["Sandbox PVC (agent-sandbox)"]
  end

  CLI -->|"Plans, reviews, flows Markdown"| RepoFS
  CLI -->|"Offline index, unsynced flow_runs, prefs"| CLISQLite
  CLI -->|"HTTPS difflab sync"| Web
  Web -->|"pg + RLS (identity, metadata, metrics)"| CorePG
  Web -->|"difflab-storage (artifact blobs)"| ObjStore
  SandboxAPI -->|"pg + RLS (runners, sandboxes, jobs)"| SandboxPG
  Pod -->|"Repo checkout + build cache (hibernate/resume)"| PVC
```

#### PostgreSQL Database Schema

Core web tables and sandbox tables share `organization_id` and `workspace_id` values with no cross-domain SQL joins. This split lets sandbox tables move to a separate database later without query rewrites.

```mermaid
erDiagram
  ORGANIZATIONS ||--o{ WORKSPACES : owns
  WORKSPACES ||--o{ ARTIFACTS : indexes
  WORKSPACES ||--o{ FLOW_RUNS : records
  WORKSPACES ||--o{ METRICS_ROLLUPS : aggregates
  ORGANIZATIONS ||--o{ WEBHOOK_INTEGRATIONS : configures

  RUNNERS ||--o{ EXECUTION_JOBS : claims
  SANDBOXES ||--o{ EXECUTION_JOBS : hosts

  ORGANIZATIONS {
    uuid id PK
    text slug UK
  }
  WORKSPACES {
    uuid id PK
    uuid organization_id FK
    text key
  }
  ARTIFACTS {
    uuid id PK
    uuid workspace_id FK
    text kind "plan | review | flow"
    text object_key "GCS / S3 blob key"
  }
  FLOW_RUNS {
    uuid id PK
    uuid workspace_id FK
    text environment "local | remote"
    text runtime_kind "host | docker | k8s-job | agent-sandbox"
    text status
  }
  METRICS_ROLLUPS {
    uuid id PK
    uuid workspace_id FK
    text bucket
  }
  WEBHOOK_INTEGRATIONS {
    uuid id PK
    uuid organization_id FK
    text provider "github | linear | standard"
  }

  RUNNERS {
    uuid id PK
    uuid organization_id
    uuid user_id "required for local; null for remote"
    text environment "local | remote"
    text runtime_kind "host | docker | k8s-job | agent-sandbox"
    text mux_backend "herdr | tmux | none"
    int max_concurrency
    timestamp presence_expires_at
  }
  SANDBOXES {
    uuid id PK
    uuid organization_id
    uuid workspace_id
    text environment "local | remote"
    text runtime_kind "host | docker | k8s-job | agent-sandbox"
    text runtime_class "gvisor | kata | default"
    text status "provisioning | ready | hibernated | terminated"
  }
  EXECUTION_JOBS {
    uuid id PK
    uuid organization_id
    uuid workspace_id
    uuid target_user_id "nullable; required for local runner claims"
    text idempotency_key "UNIQUE per org; stops retry duplicates"
    text dedupe_key "nullable; UNIQUE per org while active"
    text job_kind "sandbox_flow | ci_job"
    text status "queued | leased | running | completed | failed | canceled | interrupted"
    text lease_token
    timestamp lease_expires_at
    text callback_url
    text callback_status "pending | delivered | failed"
    int callback_attempts
    text callback_last_error
  }
```

Core web tables also keep `users`, `user_oidc_identities` (`UNIQUE (oidc_issuer, oidc_sub)` decoupled from internal `users.id` UUIDs), `organization_members`, `teams`, `git_remotes`, `flow_run_model_usage`, `bot_principals`, `user_external_identities`, `webhook_trigger_rules`, `webhook_deliveries`, and database-seeded catalog tables (`agent_catalog`, `harness_catalog`, `model_pricing_catalog`). Local CLI SQLite (`$DIFFLAB_HOME/local.sqlite`) stores only the local repo registry, local artifact index, unsynced `flow_runs` with model usage, and user preferences.

### 3. Job Queue, Deduplication, and Runner Flows

Postgres (`execution_jobs`) stores the job queue so Difflab needs no Redis or external message broker.

#### New Dispatch Request, Deduplication, and Routing

```mermaid
flowchart TD
  Req["New DispatchJob Request"] --> Idem{"Same idempotency_key already seen?"}
  Idem -->|"Yes (retry or double-click)"| ReturnExisting["Return existing job_id (no duplicate)"]
  Idem -->|"No"| ActiveCheck{"Active job exists for same dedupe_key?"}
  ActiveCheck -->|"Yes (overlapping run)"| ReturnActive["Return existing active job (deduped)"]
  ActiveCheck -->|"No"| SaveJob["Save new job as Queued in Postgres"]
  SaveJob --> Route{"User-owned job & local allowed?"}
  Route -->|"Yes: user has online laptop"| WakeLocal["Signal that user's laptop runner"]
  WakeLocal --> Picked{"Picked up in grace window?"}
  Picked -->|"Yes"| RunLocal["Runs on user's laptop"]
  Picked -->|"No (auto mode)"| StartRemote["Acquire isolated remote sandbox"]
  Route -->|"No (org-wide / webhook / remote)"| StartRemote
  StartRemote --> RunRemote["Runs in remote sandbox pod"]
```

Postgres enforces both duplicate guards with unique constraints so concurrent requests cannot race:

- Retry deduplication (`idempotency_key`): Every `DispatchJob` request sends an idempotency key (a token that makes retries safe). A `UNIQUE (organization_id, idempotency_key)` constraint blocks duplicate inserts and returns the original `job_id`.
- Overlapping-run deduplication (`dedupe_key`): Callers can send a target key such as workspace, PR, and flow name. A partial unique index on active rows (`queued`, `leased`, `running`) returns the active `job_id` instead of starting an overlapping sandbox.
- User-only local routing: A local laptop runner belongs to one `(organization_id, user_id)` pair. It picks up a job only when `job.target_user_id` matches its `user_id`. Jobs with `target_user_id = NULL` never run on developer laptops and go directly to remote sandboxes.
- Local-first spill: When `target_user_id` is set and `target_environment` is `auto`, `difflab-sandbox-api` wakes that user's online laptop runner through Postgres `LISTEN/NOTIFY` (`WakeBus`, with a slow fallback poll). If no laptop picks up the job within the grace window, the service starts a remote sandbox.

#### Job Queue Lifecycle

```mermaid
stateDiagram-v2
  [*] --> Queued: Job submitted
  Queued --> InProgress: One runner picks up job
  Queued --> Canceled: User cancels

  state "In Progress" as InProgress {
    [*] --> Assigned: Job reserved for runner
    Assigned --> Running: Runner starts & sends heartbeats
  }

  InProgress --> Completed: Finished (notify web)
  InProgress --> Failed: Job errored (notify web)
  InProgress --> Canceled: User cancels (stop runner)
  InProgress --> Queued: Runner stopped responding (re-queue)
  InProgress --> Interrupted: Retries exhausted
```

- Single-runner pickup: When two runners ask for work at the same time, Postgres locks the row for the first runner and skips it for the second (`SELECT ... FOR UPDATE SKIP LOCKED`). Two runners never execute the same job.
- Heartbeats and fencing (blocking stale runners): Each running job renews its hold (`lease_expires_at`: 5 minutes local, 2 minutes remote) with periodic `HeartbeatJob` calls. If a laptop sleeps or a pod crashes, the hold expires and Difflab re-queues the job for a remote sandbox with a new `lease_token`. If the old laptop wakes up with its old token, `HeartbeatJob` returns `job.fenced` so the laptop kills its stale local process.

#### Local Workstation Flow (`environment: local`, `runtime_kind: host | docker`)

```mermaid
sequenceDiagram
  participant Web as "difflab-web"
  participant Svc as "difflab-sandbox-api"
  participant PG as "Postgres"
  participant Laptop as "Laptop Runner (host | docker)"

  Laptop->>Svc: RegisterRunner + WatchAssignments (outbound ConnectRPC)
  Web->>Svc: DispatchJob (service JWT + sync_token)
  Svc->>PG: Save job (Queued) + notify waiting runners
  Svc-->>Web: job_id (Queued)
  Svc->>PG: Reserve job for 1 runner (atomic lock)
  Svc-->>Laptop: Push job assignment
  Note over Laptop: Runs in local worktree (host) or local container (docker)
  Laptop->>Svc: HeartbeatJob (still alive + current phase)
  Svc->>Web: State callback (Assigned / Running)
  Laptop->>Web: HTTPS difflab sync at phase boundaries (FLOW.md + logs.jsonl)
  Laptop->>Svc: CompleteJob (exit status, usage, failure log tail)
  Svc->>PG: Mark job Completed
  Svc->>Web: Completion callback (standardwebhooks)
  Web->>PG: Save flow_runs, Metrics + NOTIFY SSE subscribers
  Web-->>Svc: 200 OK
```

#### Remote Sandbox Flow (`environment: remote`, `runtime_kind: agent-sandbox | k8s-job | docker`)

```mermaid
sequenceDiagram
  participant Web as "difflab-web"
  participant Svc as "difflab-sandbox-api"
  participant PG as "Postgres"
  participant Runtime as "K8s / Docker API"
  participant Pod as "Remote Sandbox Pod"

  Web->>Svc: DispatchJob (service JWT + sync_token)
  Svc->>PG: Save job (Queued)
  Svc-->>Web: job_id (Queued)
  Note over Svc: No online local runner with free capacity
  Svc->>Runtime: Acquire (agent-sandbox CR / k8s-job / Docker container)
  Runtime-->>Pod: Start isolated container (gVisor, zero SSH, zero inbound ports)
  Pod->>Svc: Outbound RegisterRunner + WatchAssignments (--once)
  Svc->>PG: Reserve job for 1 runner (atomic lock)
  Svc-->>Pod: Push job assignment
  Pod->>Svc: HeartbeatJob (still alive + current phase)
  Svc->>Web: State callback (Assigned / Running)
  Pod->>Web: HTTPS difflab sync at phase boundaries (FLOW.md + logs.jsonl)
  Pod->>Svc: CompleteJob (exit status, usage, failure log tail)
  Svc->>Runtime: Hibernate or release sandbox (TTL / policy)
  Svc->>PG: Mark job Completed
  Svc->>Web: Completion callback (standardwebhooks)
  Web->>PG: Save flow_runs, Metrics + NOTIFY SSE subscribers
  Web-->>Svc: 200 OK
```

#### Live Flow Status and Phase-Boundary Updates

Real-time log streaming (`StreamSandboxLogs`) is explicitly out of scope for this refactor until OpenBase provides proper event-driven streaming primitives. Instead, `difflab-web` pushes lightweight status and phase updates to browsers over Server-Sent Events (SSE, `text/event-stream`) and shows full logs uploaded at phase boundaries via `difflab sync`. OpenBase Envoy Gateway and Knative Serving support long-lived SSE, WebSockets, and `h2c` streams up to 3600 seconds.

```mermaid
flowchart TD
  subgraph Browser["Browser"]
    UI["Flows & Sandboxes UI"]
  end

  subgraph Web["difflab-web (any replica)"]
    StatusSSE["SSE /api/flows/events & /api/sandboxes/events"]
    CallbackAPI["POST /api/integrations/sandbox/callback"]
    SyncAPI["POST /api/workspaces/:key/sync"]
  end

  subgraph Sandbox["Sandbox & Runner"]
    JobCtrl["difflab-sandbox-api (Job State)"]
    Runner["Runner (difflab sync at phase boundaries)"]
  end

  subgraph Data["Postgres & Object Storage"]
    FlowRuns["flow_runs + LISTEN/NOTIFY"]
    ObjStore["FLOW.md & logs.jsonl"]
  end

  JobCtrl -->|"standardwebhooks on state/phase change"| CallbackAPI
  CallbackAPI -->|"upsert flow_runs + NOTIFY"| FlowRuns
  FlowRuns -->|"wake subscribed replicas"| StatusSSE
  StatusSSE -->|"SSE status & phase push"| UI
  Runner -->|"upload phase artifacts & logs.jsonl"| SyncAPI
  SyncAPI -->|"store artifacts"| ObjStore
```

- State and phase callbacks: `difflab-sandbox-api` posts signed `standardwebhooks` callbacks on every state or phase change (`Queued`, `Assigned`, `Running` with `current_phase`, `Completed`, `Failed`, `Canceled`, `Interrupted`). `difflab-web` updates `flow_runs` and triggers Postgres `NOTIFY` so every `difflab-web` replica pushes the update to subscribed browsers without Redis.
- Phase-boundary logs and failure tails: Runners call `difflab sync` at each phase boundary so `FLOW.md` and structured UTC `logs.jsonl` (with backward-compatible reading of legacy `logs.txt`) appear in `difflab-web` immediately after each phase. On failure or timeout, `CompleteJob` includes a bounded `log_tail` snippet (last ~100 lines) in the callback so users see the failure reason without needing cluster logs.
- Reconnect safety: Browsers reconnect automatically on drop and reload current `flow_runs` state from Postgres so no status change is lost.
- Future streaming: OpenBase supports SSE, WebSockets, and `h2c` natively, so real-time log streaming can be added later as a non-breaking RPC in `proto/sandbox/v1` once OpenBase defines event-driven streaming primitives.

#### RPC Services and HTTP Endpoints

- `sandbox.v1.ExecutionService` (`DispatchJob`, `GetJob`, `CancelJob`): Used by `difflab-web` with a service JWT to enqueue, inspect, or cancel jobs.
- `sandbox.v1.SandboxService` (`ListSandboxes`, `AcquireSandbox`, `ReleaseSandbox`): Used by `difflab-web` to list, acquire, hibernate, or release remote sandboxes.
- `sandbox.v1.RunnerService` (`ListRunners`, `RevokeRunner`, `RegisterRunner`, `WatchAssignments`, `ClaimJob`, `HeartbeatJob`, `CompleteJob`): Used by `difflab-web` to inspect runners and by outbound `difflab sandbox` runners.
- `POST /api/integrations/sandbox/callback`: Signed with `standardwebhooks` (`MIT`) and retried on `5xx`. Updates `flow_runs`, phase progress, failure `log_tail`, attribution, and model usage on every state transition and signals browser SSE streams through Postgres `NOTIFY`.
- `GET /api/flows/events` and `GET /api/sandboxes/events`: Authenticated SSE (`text/event-stream`) routes on `difflab-web` that push live flow status, phase progress, and runner updates to browsers.
- `GET /healthz` and `GET /readyz`: Plain HTTP liveness and readiness probes on `difflab-web` (`/api/healthz`, `/api/readyz`) and `difflab-sandbox-api` (`/healthz`, `/readyz`).

### 4. Interfaces and Environment Configuration

```ts
export type ExecutionEnvironment = 'local' | 'remote'

// Local runners allow 'host' | 'docker'.
// Remote difflab-sandbox-api allows 'docker' | 'k8s-job' | 'agent-sandbox'.
export type SandboxRuntimeKind = 'host' | 'docker' | 'k8s-job' | 'agent-sandbox'

export interface SandboxRuntime {
  kind(): Exclude<SandboxRuntimeKind, 'host'>
  acquire(req: AcquireSandboxRequest): Promise<SandboxHandle>
  status(externalRef: string): Promise<SandboxStatus>
  release(externalRef: string): Promise<void>
}

export interface WakeBus {
  publish(channel: string, payload: Uint8Array): Promise<void>
  subscribe(channel: string, handler: (payload: Uint8Array) => void): Promise<() => Promise<void>>
}
```

```sh
# apps/difflab-web (Postgres cloud/Compose/K8s container-first; local SQLite via difflab server up)
DATABASE_URL=postgres://...
DIFFLAB_PUBLIC_URL=https://difflab.example.com
DIFFLAB_LOG=info
DIFFLAB_LOG_FORMAT=jsonl
DIFFLAB_ALERT_WEBHOOK_URL=https://hooks.slack.com/services/... # optional alert webhook
DIFFLAB_AUTH_PROVIDER=oidc
OIDC_ISSUER_URL=https://idp.example.com
OIDC_CLIENT_ID=...
OIDC_CLIENT_SECRET=...
DIFFLAB_STORAGE_PROVIDER=s3 # s3 | gcs
DIFFLAB_SANDBOX_BACKEND=connectrpc # connectrpc | legacy (transition flag)
SANDBOX_API_URL=http://difflab-sandbox-api:8080
SANDBOX_SERVICE_JWT_SECRET=...
SANDBOX_CALLBACK_SIGNING_SECRET=...

# apps/difflab-sandbox-api (ConnectRPC sandbox service)
DATABASE_URL=postgres://...
DIFFLAB_LOG=info
DIFFLAB_LOG_FORMAT=jsonl
DIFFLAB_ALERT_WEBHOOK_URL=https://hooks.slack.com/services/... # optional alert webhook
SANDBOX_RUNTIME=agent-sandbox # agent-sandbox | k8s-job | docker
SANDBOX_NAMESPACE=difflab-sandboxes
SANDBOX_RUNTIME_CLASS=gvisor
SANDBOX_SERVICE_JWT_SECRET=...
SANDBOX_CALLBACK_SIGNING_SECRET=...
```

### 5. Deployment Topologies

- Local CLI and zero-Docker UI: `apps/difflab-cli` and `difflab server up` (`DIFFLAB_MODE=local`) run with `libs/difflab-db` (`$DIFFLAB_HOME/local.sqlite`) and `.difflab/` files. No Docker is needed.
- Local Docker Compose: Runs `difflab-web`, `difflab-sandbox-api` (`docker` driver), Postgres, and VersityGW, with optional laptop `difflab sandbox up --sandbox=host|docker`.
- Enterprise Kubernetes: Runs the same `difflab-web` and `difflab-sandbox-api` containers against customer Postgres and object storage, using `k8s-job` or `agent-sandbox`.
- Hosted SaaS (`cloudvoyant/difflab-io`): Adopts dedicated GCP project `difflab-io` (`850911899305`) in `infra/shared` via OpenBase `v0.9.0` `gcp.NewProject` (keeping GCS buckets, Secret Manager secrets, Artifact Registry, and routed `difflab-io-*` Cloud Logging pod logs in `difflab-io`), while deploying `difflab-web`, `difflab-sandbox-api`, and a gVisor `k8s.NewSandboxPool` in one `difflab-io-<env>` namespace on the shared `devops-466002` OpenBase GKE cluster (`minScale: 1` on `dev`/`stage`/`prod`, `minScale: 0` with Envoy preview protection on `preview-*`, with a 1-line switch to a dedicated `difflab-io` GKE cluster later), backed by Neon Postgres, Workload Identity GCS, and a dedicated `Difflab` org inside the shared `cloudvoyant.io` Kinde Business (`auth.cloudvoyant.io`) strictly for customer authentication. Staff edge authentication on `*.based.cloudvoyant.io` (separate from legacy Cloud Run on `gcp.cloudvoyant.io`) uses Envoy Gateway `InternalAuth` with Google Workspace Internal OIDC (`https://accounts.google.com`, `OIDCRedirectURL: https://auth.based.cloudvoyant.io/oauth2/callback`, `OIDCCookieDomain: based.cloudvoyant.io`, stored in `devops-466002` Secret Manager `platform-internal-oidc`).

### 6. Security, Zero-SSH, and Observability

- No SSH into remote sandboxes: Difflab removes its SSH User CA and never runs `sshd` or opens inbound SSH ports in sandbox pods. Operators use phase-boundary `difflab sync` logs, status updates, `CancelJob`, and `ReleaseSandbox` instead.
- User-only laptop isolation: Local runners accept only jobs that match their own `(organization_id, user_id)`. Org-wide webhooks and teammate jobs never touch a developer's laptop.
- Least-privilege compute isolation: `difflab-web` holds no Kubernetes permissions. Remote sandbox pods run non-root under gVisor or Kata with egress `NetworkPolicy` blocking cloud metadata IPs (`169.254.169.254`) and unauthorized namespaces. Database URLs, OIDC secrets, and callback keys never enter sandbox containers.
- Signed service boundaries: `difflab-web` sends short-lived service JWTs to `difflab-sandbox-api`. Callbacks use `standardwebhooks` raw-byte signatures and replay windows.
- Product-ejection auth safeguard: Difflab uses a dedicated `Difflab` org inside the shared `cloudvoyant.io` Kinde Business (`auth.cloudvoyant.io`) strictly for customer authentication. Internal `users.id` is always a Difflab-generated UUID decoupled from `(oidc_issuer, oidc_sub)` in `user_oidc_identities`, with `email_verified`-gated re-linking on issuer cutover (zero foreign-key migration to a standalone Difflab Kinde Business, Better Auth, OpenBase `based auth` `P-CLO-145`, or any OIDC IdP). Org and role authorization stays strictly in Difflab Postgres (`organizations`, `organization_members`, `teams`).
- Edge preview auth: OpenBase Envoy Gateway `SecurityPolicy` protects hosted `preview-*` stacks on `*.based.cloudvoyant.io` via Google Workspace Internal OIDC (`https://accounts.google.com`, `OIDCRedirectURL: https://auth.based.cloudvoyant.io/oauth2/callback`, `OIDCCookieDomain: based.cloudvoyant.io`, stored in `devops-466002` Secret Manager `platform-internal-oidc`) while allowing `PublicPaths` (`/api/webhooks/`, `/api/integrations/sandbox/callback`, `/api/healthz`, `/sandbox.v1.RunnerService/`).
- Cloud Logging observability: Both containers emit JSONL wide-event logs (`logx.ts`, `DIFFLAB_LOG=info`, `DIFFLAB_LOG_FORMAT=jsonl`) and pass `x-request-id` across ConnectRPC and callbacks. Failure events (`sandbox.acquire_failed`, `sandbox.job_failed`, `sandbox.job_fenced`, `sandbox.callback_failed`) feed Cloud Logging alerts and optional `DIFFLAB_ALERT_WEBHOOK_URL` posts.

### 7. Verification Ownership

- OpenBase (`P-CLO-123`) owns Kubernetes and gVisor isolation, `NetworkPolicy`, `ResourceQuota`, Workload Identity, and live GKE orphan cleanup.
- Difflab (`P-DIFF-137`) owns end-to-end verification of `apps/difflab-sandbox-api`, `difflab-cli`, and `difflab-web`:
  - Runner and fault tests (`DIFF-445`): Live Docker sandboxes, concurrent 2-runner pickup race, stream reconnect, stale-lease fencing, mid-run `CancelJob`, non-zero exits, secret isolation, `standardwebhooks` callback retry and `401` rejection, and zero orphan containers.
  - Multi-driver `kind` tests (`DIFF-447`): Full runs on both `k8s-job` and `agent-sandbox` (PVC hibernate and resume, phase-boundary sync, cancel, idle cleanup, zero orphans) plus one live LLM flow (`DIFFLAB_E2E_LIVE_LLM=1`) updating `flow_runs` and Metrics.
  - Hosted GKE tests (`DIFF-448`): Live `dev` and `preview-*` runs with AgentMail OTP, Workload Identity GCS, and a live LLM flow on the gVisor `SandboxPool`.

### Positive Consequences

- Keeps Difflab self-contained in one repository and one CLI binary for easy OSS self-hosting.
- Deletes Vercel adapters, GCE sandbox code, legacy runner hub, and SSH User CA while preserving zero-Docker `difflab server up` and single-package `libs/difflab-db` maintainability.
- Keeps `apps/difflab-sandbox-api` behind a versioned Protobuf contract for independent scaling or future extraction.

### Negative Consequences

- `apps/difflab-sandbox-api` uses Bun (~80 to 120 MB RAM per pod) instead of a smaller Go binary.
- Developers who want the local browser UI must run `docker compose up` instead of zero-Docker `difflab server up`.

### Open Unknowns

- Migration note for existing users who run `difflab server up` against `local.sqlite`.
- Whether hosted `difflab-sandbox-api` uses a second Neon database or an isolated schema inside the primary Neon database.

## Decision History

- `2026-12-27`: Aligned with OpenBase ADR 0001 and ADR 0002 (3-primitive `libs/components/k8s` API, Envoy preview protection, and unified `Links`). Status remains `proposed`.
- `2026-12-28`: Adopted dedicated TS/Bun ConnectRPC `apps/difflab-sandbox-api` inside `difflab-io/difflab`, removed remote SSH, unified `environment` (`local` | `remote`) and `runtime_kind` (`host` | `docker` | `k8s-job` | `agent-sandbox`), added Postgres deduplication (`idempotency_key` and `dedupe_key`), and simplified prose and diagrams. Status remains `proposed`.

## References

- Companion webhook decision: [ADR 0010](../0010-inbound-webhooks-and-event-dispatch/ADR.md)
- Companion OpenBase ADR 0001: `cloudvoyant/openbase:adr/0001-kubernetes-primitives-and-gke-cluster/ADR.md`
- Companion OpenBase Solution Architecture: `cloudvoyant/openbase:adr/0001-kubernetes-primitives-and-gke-cluster/solution-architecture.md`
- Companion OpenBase ADR 0002: `cloudvoyant/openbase:adr/0002-unified-component-contracts-branchfrom-links-visibility/ADR.md`
- System architecture overview: [docs/architecture/index.md](../../docs/architecture/index.md)
- Related backlog items: [DIFF-325](https://linear.app/cloudvoyant/issue/DIFF-325/split-bunsqlite-adapter-out-of-libsdifflab-db-into-dedicated), [DIFF-423](https://linear.app/cloudvoyant/issue/DIFF-423/unify-embedded-difflab-web-entrypoint-resolution-across-local-and)
- Prior sandbox runner decision: [ADR 0008](../0008-sandbox-runner-daemon/ADR.md)
