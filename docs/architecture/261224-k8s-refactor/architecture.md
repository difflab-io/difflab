# Kubernetes-Native Difflab and Dedicated Sandbox Service: software architecture

## Overview

This architecture moves Difflab off Vercel and GCE onto Kubernetes and isolates sandbox orchestration in a dedicated TypeScript and Bun ConnectRPC service (`apps/difflab-sandbox-api`) inside `difflab-io/difflab`. Keeping the sandbox service behind `proto/sandbox/v1/*.proto` keeps open-source self-hosting simple while allowing independent scaling or future extraction with zero caller changes. The stack uses permissive CNCF and Kubernetes tools (`Envoy Gateway`, `cert-manager`, `kubernetes-sigs/agent-sandbox`, `gVisor`, `Pulumi`, `ConnectRPC`, and `VersityGW`).

Four repositories participate. `cloudvoyant/openbase` supplies three Kubernetes Pulumi primitives (`Cluster`, `Service`, `SandboxPool`) and `gcp.NewGKECluster`. `cloudvoyant/platform` runs the shared GKE cluster in `devops-466002`. `difflab-io/difflab` ships `apps/difflab-web`, `apps/difflab-sandbox-api`, and `apps/difflab-cli`. `cloudvoyant/difflab-io` deploys hosted SaaS on that cluster with Neon Postgres and Workload Identity GCS.

Out of scope for this refactor: SSH into remote sandboxes, real-time sandbox log streaming (deferred until OpenBase defines event-driven streaming primitives), official Helm charts, in-cluster OpenBase databases or object stores, Crossplane, custom Kubernetes operators, full CI DAG scheduling, and zero-Docker local browser UI hosting.

## Requirement

### Functional

- Self-hosters can run Difflab with OCI containers (`difflab-web` and `difflab-sandbox-api`) and `docker-compose.yml`, deploy on any Kubernetes cluster with zero cluster-admin CRDs (`k8s-job`) or with `agent-sandbox`, or deploy via OpenBase Pulumi on Knative (`minScale: 1` for `dev` and `prod`, `minScale: 0` for `preview-*`).
- Developers can run `difflab-cli` offline against a dedicated SQLite store with zero Docker, and run `difflab-web` plus `difflab-sandbox-api` locally through Docker Compose or `kind` against Postgres and VersityGW.
- Local workstation runners (`difflab sandbox up --sandbox=host|docker`) and remote sandbox pods (`difflab sandbox up --once`) connect outbound to `difflab-sandbox-api` over ConnectRPC with zero inbound ports.
- `difflab-sandbox-api` manages remote sandboxes through `kubernetes-sigs/agent-sandbox` (gVisor or Kata with hibernate and resume), zero-CRD `k8s-job`, or local `docker`.
- `difflab-web` dispatches jobs, lists runners and sandboxes, receives live status and phase updates over SSE, renders phase-boundary `difflab sync` logs, and cancels runs through ConnectRPC without holding cluster RBAC, WebSocket hubs, or SSH certificate logic.
- `difflab-sandbox-api` posts signed `standardwebhooks` callbacks back to `difflab-web` to update `flow_runs` and Metrics.
- Existing plans, reviews, flows, sync, webhooks, and metrics pass regression tests after every merged wave.

### Non-Functional

- Every dependency uses a permissive license (`Apache-2.0`, `MIT`, `BSD`, `ISC`, or `PostgreSQL`). AGPL, GPL, SSPL, and BSL components are excluded.
- Hosted SaaS and self-hosted deployments run the exact same `difflab-web` and `difflab-sandbox-api` container images.
- Remote sandbox pods run non-root under gVisor or Kata with least-privilege RBAC, egress `NetworkPolicy`, zero SSH, and zero access to database URLs, OIDC secrets, or callback signing keys.
- Stale runner leases fence cleanly so a waking laptop kills its local process instead of overwriting a remote sandbox run.
- Every repository `main` branch stays green with passing tests and builds after every merged PR.

## Design

### Technology Choices

- Kubernetes IaC (SaaS and BYOC): Pulumi Go OpenBase components (`Apache-2.0`). Self-hosters use OCI containers and `docker-compose.yml`.
- Hosted cluster: Zonal GKE Standard in `devops-466002` with a small app pool, scale-to-zero Spot gVisor sandbox pool, Workload Identity, Envoy Gateway, Knative Serving, and keyless `cert-manager` TLS (`*.based.cloudvoyant.io`, avoiding collision with legacy Cloud Run on `gcp.cloudvoyant.io`).
- Sandbox service: `apps/difflab-sandbox-api` on TypeScript and Bun (`@connectrpc/connect-node`, `buf`, `@kubernetes/client-node`, `docker` driver).
- Job queue and wakeups: Postgres `execution_jobs` with `FOR UPDATE SKIP LOCKED` and `LISTEN/NOTIFY` behind `WakeBus`.
- Remote sandbox isolation: `kubernetes-sigs/agent-sandbox` (`Apache-2.0`) with gVisor or Kata, plus zero-CRD `k8s-job` fallback and zero SSH.
- Databases: Postgres for `difflab-web` and `difflab-sandbox-api` (Neon in SaaS, BYO in Kubernetes, Compose locally). Dedicated SQLite (`bun:sqlite`) in `difflab-cli` only.
- Object storage: GCS, S3, or R2 in production, and Apache-2.0 VersityGW locally.

### Components and Responsibilities

```mermaid
flowchart TD
  subgraph Client["Client"]
    Browser["Web Browser"]
    DCLI["difflab-cli"]
    LocalRunner["Local Runner"]
  end

  subgraph Services["Services"]
    DWeb["difflab-web"]
    DSandbox["difflab-sandbox-api"]
    DWeb -->|"ConnectRPC sandbox.v1 (JWT)"| DSandbox
    DSandbox -->|"standardwebhooks callbacks"| DWeb
  end

  subgraph Infra["Infra"]
    OpenBase["OpenBase K8s (difflab-io)"]
    PCluster["Platform GKE (Envoy + Knative)"]
    SandboxCompute["Sandbox Compute (gVisor / k8s-job / Docker)"]
    LocalData["Self-Hosted Postgres + VersityGW"]
    OpenBase -->|"Pulumi k8s.NewService / NewSandboxPool"| PCluster
  end

  subgraph ThirdParty["3rd-Party SaaS"]
    Neon["Neon Postgres"]
    GCS["GCP Cloud Storage"]
    OIDC["Kinde / OIDC IdP"]
    Integrations["GitHub, Linear & OpenRouter"]
  end

  Browser -->|"HTTPS + SSE (OIDC)"| DWeb
  DCLI -->|"HTTPS difflab sync"| DWeb
  LocalRunner -->|"Outbound ConnectRPC (h2c / HTTP/1.1)"| DSandbox

  DWeb -->|"OCI container deploy"| OpenBase
  DSandbox -->|"OCI container deploy"| OpenBase
  DSandbox -->|"K8s CRD / Batch / Docker API (no SSH)"| SandboxCompute
  DWeb -->|"pg + S3 API (local / BYO)"| LocalData
  DSandbox -->|"pg job queue & wakeups"| LocalData

  DWeb -->|"pg TLS (hosted SaaS)"| Neon
  DSandbox -->|"pg TLS (hosted SaaS)"| Neon
  DWeb -->|"Workload Identity GCS API"| GCS
  DWeb -->|"OIDC OAuth2"| OIDC
  DWeb <-->|"Signed webhooks / REST"| Integrations
  SandboxCompute -->|"HTTPS LLM inference"| Integrations
```

- `cloudvoyant/openbase`: Unifies `BranchConfig`, `Links`, `core.Visibility`, and `openbase.LookupEnv` (`DIFF-344`, OpenBase ADR 0002). Adds `gcp.NewGKECluster` and three `libs/components/k8s` primitives (`Cluster`, `Service`, `SandboxPool`).
- `cloudvoyant/platform`: Provisions the shared GKE cluster (`devops-466002`, pinned to `cloudvoyant/openbase` `v0.9.0`), Envoy Gateway (`InternalAuth` backed by Google Workspace Internal OIDC at `https://accounts.google.com` with `OIDCRedirectURL: https://auth.based.cloudvoyant.io/oauth2/callback`, `OIDCCookieDomain: based.cloudvoyant.io`, stored in `devops-466002` Secret Manager `platform-internal-oidc`), `cert-manager`, Knative Serving, and `agent-sandbox`, then exports the `k8s.Cluster` reference.
- `difflab-io/difflab`: Owns `apps/difflab-web`, `apps/difflab-sandbox-api`, `apps/difflab-cli`, OCI containers, `docker-compose.yml`, and dual-driver `kind` tests.
- `cloudvoyant/difflab-io`: Adopts dedicated GCP project `difflab-io` (`850911899305`) in `infra/shared` via OpenBase `v0.9.0` `gcp.NewProject` so GCS buckets, Secret Manager secrets, private Docker Artifact Registry, and routed `difflab-io-*` pod logs (`$0/mo` Cloud Logging sink from `devops-466002`) live in `difflab-io`, while compute starts on the shared GKE cluster in `devops-466002` (`k8s.LookupCluster(plat, "k8s")`) with a 1-line switch to a dedicated `difflab-io` GKE cluster later. Configures `infra/shared` (`kinde.NewProject`) and `infra/env` (`kinde.NewOidcApp`) to use the dedicated `Difflab` org inside the shared `cloudvoyant.io` Kinde Business (`auth.cloudvoyant.io`) strictly for customer authentication, while staff edge authentication on `*.based.cloudvoyant.io` uses Google Workspace Internal OIDC. Deploys `difflab-web`, `difflab-sandbox-api`, and gVisor `k8s.NewSandboxPool` with Neon Postgres and Workload Identity GCS, then retires Vercel, Cloud Run, and GCE.

### Data and Control Flow

#### New Dispatch Request, Deduplication, and Routing

Postgres stops duplicate jobs at two layers. A `UNIQUE (organization_id, idempotency_key)` constraint catches exact retries and returns the original `job_id`. An optional partial unique index on active rows (`dedupe_key`) returns the existing active job when two triggers target the same PR and flow at once.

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

Local laptop runners accept only jobs where `job.organization_id = runner.organization_id` and `job.target_user_id = runner.user_id`. Jobs with `target_user_id = NULL` never wake a developer's laptop.

#### Job Queue Lifecycle (`execution_jobs` in Postgres)

Postgres locks each picked row (`FOR UPDATE SKIP LOCKED`) so only one runner claims a job. Active runners send periodic heartbeats. If a runner stops responding, Difflab re-queues the job for a remote sandbox and returns `job.fenced` if the old runner wakes up later.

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

#### Local Workstation Execution (`environment: local`, `runtime_kind: host | docker`)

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

#### Remote Sandbox Execution (`environment: remote`, `runtime_kind: agent-sandbox | k8s-job | docker`)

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

Real-time log streaming is deferred until OpenBase provides event-driven streaming primitives. `difflab-web` pushes lightweight status and phase updates over Server-Sent Events (SSE, `text/event-stream`) and shows full logs synced at each phase boundary via `difflab sync` (plus a bounded failure `log_tail` snippet on error).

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

### Interfaces and Contracts

#### Storage Split (What Is Stored Where)

```mermaid
flowchart TD
  subgraph Writers["Writers"]
    CLI["difflab-cli"]
    Web["difflab-web"]
    SandboxAPI["difflab-sandbox-api"]
    Pod["Remote Sandbox Pod"]
  end

  subgraph LocalStore["Local Machine"]
    RepoFS["Repo .difflab/ Files"]
    CLISQLite["libs/difflab-db-sqlite (local.sqlite)"]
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

#### Isolated Sandbox Persistence Tables

```mermaid
erDiagram
  RUNNERS ||--o{ EXECUTION_JOBS : claims
  SANDBOXES ||--o{ EXECUTION_JOBS : hosts

  RUNNERS {
    uuid id PK
    string organization_id
    string user_id
    string environment "local | remote"
    string runtime_kind "host | docker | k8s-job | agent-sandbox"
    string mux_backend "herdr | tmux | none"
    int max_concurrency
    string status "online | offline"
    timestamp presence_expires_at
  }

  SANDBOXES {
    uuid id PK
    string organization_id
    string workspace_id
    string environment "local | remote"
    string runtime_kind "host | docker | k8s-job | agent-sandbox"
    string external_ref
    string runtime_class "gvisor | kata | default"
    string status "provisioning | ready | hibernated | terminated"
  }

  EXECUTION_JOBS {
    uuid id PK
    string organization_id
    string workspace_id
    string target_user_id "nullable; required for local claims"
    string idempotency_key "UNIQUE per org; stops retry duplicates"
    string dedupe_key "nullable; UNIQUE per org while active"
    string job_kind "sandbox_flow | ci_job"
    string status "queued | leased | running | completed | failed | canceled | interrupted"
    string lease_token
    timestamp lease_expires_at
    string target_environment "auto | local | remote"
    string external_ref
    string callback_url
    string callback_status "pending | delivered | failed"
    int callback_attempts
    string callback_last_error
  }
```

#### Product-Ejection Auth Safeguard

Difflab uses a dedicated `Difflab` org inside the shared `cloudvoyant.io` Kinde Business (`auth.cloudvoyant.io`) strictly for customer authentication. Internal `users.id` UUIDs stay decoupled from `(oidc_issuer, oidc_sub)` so moving off the shared `cloudvoyant.io` Kinde Business later to a standalone Difflab Kinde Business, Better Auth, OpenBase `based auth` (`P-CLO-145`), or any other OIDC provider requires zero database foreign-key migration. Staff edge authentication on `*.based.cloudvoyant.io` stays separate on Envoy Gateway `InternalAuth` backed by Google Workspace Internal OIDC (`https://accounts.google.com`, `OIDCRedirectURL: https://auth.based.cloudvoyant.io/oauth2/callback`, `OIDCCookieDomain: based.cloudvoyant.io`, stored in `devops-466002` Secret Manager `platform-internal-oidc`).

- Decoupled user IDs: Every domain table references internal `users.id` (always a freshly generated UUID in Difflab Postgres, never an IdP `sub` even when the IdP issues a UUID-formatted `sub`).
- Separate OIDC identity links: `user_oidc_identities` maps `(oidc_issuer, oidc_sub)` uniquely to `users.id`. On login, `difflab-web` resolves `(oidc_issuer, oidc_sub)` first. If no link exists and the IdP returns `email_verified = true`, `difflab-web` re-links the new issuer and subject to the matching `users.email` row so an issuer cutover preserves all user history seamlessly.
- Product-local authorization: Organizations, memberships, teams, and roles live exclusively in Difflab Postgres (`organizations`, `organization_members`, `teams`). No authorization check reads Kinde orgs or IdP role claims.

#### Versioned ConnectRPC Contract (`proto/sandbox/v1/*.proto`)

- `GET /healthz` and `GET /readyz`: Liveness and readiness probes on `difflab-sandbox-api`.
- `sandbox.v1.ExecutionService` (`DispatchJob`, `GetJob`, `CancelJob`): Enqueues, inspects, and cancels jobs.
- `sandbox.v1.SandboxService` (`ListSandboxes`, `AcquireSandbox`, `ReleaseSandbox`): Manages remote sandboxes with zero SSH (real-time log streaming deferred to future event-driven OpenBase primitives).
- `sandbox.v1.RunnerService` (`ListRunners`, `RevokeRunner`, `RegisterRunner`, `WatchAssignments`, `ClaimJob`, `HeartbeatJob`, `CompleteJob`): Manages runners and outbound ConnectRPC sessions.
- Outbound `POST <callback_url>` (`standardwebhooks` `MIT`): Sends signed job state and phase transitions, runner environment, exit codes, bounded failure `log_tail`, and token usage back to `difflab-web`, retrying on `5xx`.
- Browser SSE routes (`GET /api/flows/events`, `GET /api/sandboxes/events`): Push live flow status and phase updates via Postgres `LISTEN/NOTIFY`; full `FLOW.md` and structured UTC `logs.jsonl` (with legacy `logs.txt` fallback) appear at phase boundaries via `difflab sync`.
- Observability: Both containers emit JSONL wide-event logs (`logx.ts`, `DIFFLAB_LOG=info`, `DIFFLAB_LOG_FORMAT=jsonl`) for GCP Cloud Logging, pass `x-request-id` across RPCs and callbacks, log canonical failure events (`webhook.outbox_exhausted`, `sandbox.acquire_failed`, `sandbox.job_failed`, `sandbox.job_fenced`, `sandbox.callback_failed`), and support optional `DIFFLAB_ALERT_WEBHOOK_URL` posts.

## Implementation

### Repository Ownership

```text
[M] modified  [A] added  [D] deleted
openbase/
└── libs/components/
    ├── [M] core/                     BranchConfig, Links, Visibility, and LookupEnv (DIFF-344)
    ├── [M] gcp/                      add gcp.NewGKECluster
    └── [A] k8s/                      Cluster, Service, and SandboxPool

platform/
└── infra/platform/
    └── [M] main.go                   shared GKE cluster, Envoy, cert-manager, Knative, agent-sandbox

difflab/
├── proto/sandbox/v1/                 [A] Protobuf v3 ConnectRPC contract
├── apps/
│   ├── difflab-cli/
│   │   └── [M] src/                  CLI-only SQLite, drop embedded web server, add difflab sandbox up
│   ├── difflab-sandbox-api/          [A] TS/Bun ConnectRPC sandbox service + OCI Dockerfile
│   └── difflab-web/
│       ├── [M] svelte.config.js      adapter-node only, drop adapter-vercel in Wave 4
│       └── src/lib/server/
│           ├── [A] sandbox/          ConnectRPC client + standardwebhooks callback ingest
│           ├── [M] sandboxes/        cut over to difflab-sandbox-api, prune WS hub and SSH CA
│           └── [D] storage/local-fs.ts  remove local SQLite/FS web mode in Wave 2
├── libs/
│   ├── [M] difflab-db/               Postgres-only schema, queries, and migrations
│   ├── [A] difflab-db-sqlite/        CLI-only SQLite store (DIFF-325)
│   ├── [A] sandbox/                  agent-sandbox, k8s-job, and docker drivers + WakeBus + SDK
│   └── [D] difflab-gce-sandbox-provider/  delete in Wave 4
└── [M] docker-compose.yml            difflab-web, difflab-sandbox-api, Postgres, VersityGW

difflab-io/
└── infra/
    ├── [M] shared/                   gcp.NewProject (difflab-io / 850911899305), Artifact Registry, Neon project, shared cloudvoyant.io Kinde Business (Difflab org)
    └── [M] env/                      difflab-web, difflab-sandbox-api, SandboxPool (on devops-466002 GKE), Neon, Kinde OIDC (Difflab org), GCS (in difflab-io)
```

### Safe Additive Cutover

1. Wave 1 hardens `difflab-web` for Kubernetes (`DIFF-443`) and switches MCP progress logs to UTC `logs.jsonl` with legacy `logs.txt` fallback (`DIFF-450`) while OpenBase unifies core interfaces (`DIFF-344`).
2. Wave 2 splits Postgres-only `libs/difflab-db` and CLI-only `libs/difflab-db-sqlite`, and adds the `user_oidc_identities` product-ejection auth safeguard (`DIFF-444`).
3. Wave 3 builds `apps/difflab-sandbox-api`, `proto/sandbox/v1`, `libs/sandbox`, and `difflab sandbox up --sandbox=host|docker` behind `DIFFLAB_SANDBOX_BACKEND` with fault tests (`DIFF-445`).
4. Wave 4 flips to `difflab-sandbox-api` by default, deletes GCE, Vercel, legacy runner hub, and SSH CA (`DIFF-446`), and runs `k8s-job`, `agent-sandbox`, and live LLM tests on `kind` (`DIFF-447`).
5. Wave 5 adopts GCP project `difflab-io` (`850911899305`) via `gcp.NewProject` in `infra/shared`, switches `cloudvoyant/difflab-io` to the dedicated `Difflab` org inside the shared `cloudvoyant.io` Kinde Business, deploys onto the shared GKE cluster in `devops-466002` (`DIFF-448`, gated on `CLO-295`, `CLO-298`, `CLO-299`, `CLO-300`), and runs live AgentMail OTP (`adalovelace` and `alanturing`) plus live LLM tests. Wave 6 retires legacy Vercel, Cloud Run, and GCE stacks (`DIFF-449`).

## References

- Difflab ADR 0009: [ADR.md](../../../adr/0009-sandbox-connectrpc-service-and-persistence-split/ADR.md)
- Difflab ADR 0010: [ADR.md](../../../adr/0010-inbound-webhooks-and-event-dispatch/ADR.md)
- OpenBase ADR 0001: `cloudvoyant/openbase:adr/0001-kubernetes-primitives-and-gke-cluster/ADR.md`
- OpenBase Solution Architecture: `cloudvoyant/openbase:adr/0001-kubernetes-primitives-and-gke-cluster/solution-architecture.md`
- OpenBase ADR 0002: `cloudvoyant/openbase:adr/0002-unified-component-contracts-branchfrom-links-visibility/ADR.md`
- Linear project: [P-DIFF-137 difflab refactor k8s native](https://linear.app/cloudvoyant/project/difflab-refactor-k8s-native-d2f466c21db2)
- OpenBase interface unification: [DIFF-344](https://linear.app/cloudvoyant/issue/DIFF-344/unify-openbase-component-branching-sharedenv-resource-interfaces-and)
- Upstream K8s agent sandbox project: `kubernetes-sigs/agent-sandbox` (Apache-2.0)
- Current Difflab deployment design: [docs/architecture/deployment.md](../deployment.md)
