---
title: 'In-process Kubernetes sandbox orchestration, OIDC identity decoupling, and container-first deployment'
status: proposed
deciders: 'Difflab maintainers'
date: '2026-12-31'
---

# In-process Kubernetes sandbox orchestration, OIDC identity decoupling, and container-first deployment

## Context and Problem Statement

Difflab mixes product workflows (plans, reviews, flows, metrics, and UI) with cloud-specific hosting and legacy sandbox infrastructure.

```mermaid
flowchart TD
  subgraph Client["Client"]
    Browser["Web Browser"]
    CLI["apps/difflab-cli"]
  end

  subgraph LegacyWeb["Legacy apps/difflab-web"]
    Vercel["Vercel SSR Adapter"]
    RunHub["Legacy Runner Hub + SSH CA"]
  end

  subgraph LegacyInfra["Legacy Cloud Infra"]
    CloudRun["Cloud Run WS Proxy"]
    GCE["GCE VM Templates"]
  end

  Browser -->|"HTTPS"| Vercel
  CLI -->|"HTTPS sync"| Vercel
  Vercel -->|"WS proxy hop"| CloudRun
  CloudRun -->|"VM lifecycle + SSH CA"| GCE
  RunHub -->|"Provision VMs"| GCE
```

This coupling creates three problems:

1. Hosted `difflab-web` depends on Vercel (`@sveltejs/adapter-vercel`), a Cloud Run proxy, and GCE virtual machines (`libs/difflab-gce-sandbox-provider`). Enterprise teams cannot deploy this stack on their own Kubernetes clusters.
2. Remote sandbox provisioning relies on custom GCE VM templates, static IPs, WebSocket proxies, an SSH User CA, and custom Docker container glue instead of standard Kubernetes primitives (`kubernetes-sigs/agent-sandbox` and `batch/v1` `Job`) alongside local workstation runners (`host`).
3. OIDC logins previously coupled `users.id` to UUID-formatted IdP `sub` values and lacked verified-email re-linking, making future IdP cutover risky.

If Difflab keeps this structure, every deployment carries GCP/Vercel vendor lock-in and unnecessary bespoke VM, Docker, and SSH maintenance.

## Decision Drivers

- Keep `difflab-io/difflab` self-contained in one repository, one server container (`difflab-web`), one sandbox library (`libs/difflab-sandbox`), and one CLI binary (`difflab-cli`).
- Support only **two execution runtimes** across **three environments**: local workstation `host` execution (worktrees via `herdr`/`tmux`, zero containers) and Kubernetes execution (`kubernetes-sigs/agent-sandbox` and zero-CRD `batch/v1` `k8s-job`) shared across local `kind`, enterprise K8s, and hosted GKE. Drop any custom Docker sandbox driver (`docker.ts`) and delete all GCE, Vercel, legacy WebSocket hub, and SSH User CA code.
- Use `kubernetes-sigs/agent-sandbox`'s native Kubernetes API (`Sandbox`, `SandboxTemplate`, `SandboxWarmPool`, `SandboxClaim`), `sandbox-router`, and `sandboxd` runtime layer directly instead of wrapping them in a second bespoke ConnectRPC/Protobuf service and internal signed callback loop over the same Postgres database.
- Remove SSH access to remote sandboxes completely. Operators monitor runs through phase-boundary `difflab sync` logs, SSE status updates, and cancel/release actions instead of `sshd` or SSH certificates.
- Keep `libs/difflab-db` unchanged (preserving zero-Docker `difflab server up` and offline CLI/MCP workflows) and decouple internal `users.id` UUIDs from OIDC `(oidc_issuer, oidc_sub)` via `user_oidc_identities`.
- Ship one standard OCI container (`difflab-web`) plus the sandbox runner image (`difflab-sandbox-runner`), local `kind` / Compose dev setup, and concise Kubernetes contract docs. Do not maintain Vercel adapters or Helm charts.
- Use only permissive licenses (`Apache-2.0`, `MIT`, `BSD`, `ISC`, or `PostgreSQL`). Replace AGPLv3 MinIO with Apache-2.0 VersityGW in local self-hosted dev.

## Considered Options

### Axis 1: Sandbox Orchestration Boundary

```mermaid
flowchart TD
  Axis1["Axis 1: Sandbox Orchestration Boundary"]
  Axis1 -->|"Chosen: 1 server, direct K8s API"| Opt1A["In-Process libs/difflab-sandbox Inside difflab-web"]
  Axis1 -->|"Rejected: duplicates agent-sandbox API"| Opt1B["Dedicated TS/Bun ConnectRPC Service"]
  Axis1 -->|"Rejected: cross-repo lockstep"| Opt1C["External Repo Go Service"]
```

#### Option 1A: In-Process `libs/difflab-sandbox` Inside `difflab-web` Calling Kubernetes Directly (Chosen)

Keep sandbox orchestration inside `difflab-web` behind a single refactored library (`libs/difflab-sandbox`) with isolated Postgres sandbox tables (`runners`, `sandboxes`, `execution_jobs`). For Kubernetes sandboxes (local `kind`, enterprise K8s, and hosted GKE), `libs/difflab-sandbox` talks directly to the Kubernetes API using two drivers: `agent-sandbox` (`agents.x-k8s.io/v1alpha1` `Sandbox` / `SandboxClaim` / `SandboxWarmPool` with gVisor or Kata, plus optional `sandboxd` / `sandbox-router` integration) and zero-CRD `k8s-job` (`batch/v1` `Job`). For local developer laptops, `difflab sandbox up` runs directly on the host via `MuxAdapter` (`herdr` / `tmux` / `none`) and connects to `difflab-web` over authenticated HTTP/SSE backed by Postgres `FOR UPDATE SKIP LOCKED`, `lease_token` fencing, and `LISTEN/NOTIFY`.

`kubernetes-sigs/agent-sandbox` already provides an official TypeScript SDK (`clients/typescript/agentic-sandbox-client`, Apache-2.0, ESM / Node 22+) covering `SandboxClaim` lifecycle and `sandboxd` command/file operations, alongside Go and Python SDKs. Because `agentic-sandbox-client` is not yet published on public npm, `libs/difflab-sandbox` keeps a thin `SandboxRuntime` interface backed by `@kubernetes/client-node` (or a pinned vendored build of `agentic-sandbox-client`) so Difflab can adopt the published npm package without changing callers.

##### Pros

- Ships one server container (`difflab-web`) with zero extra K8s Deployment/Service, no `SANDBOX_API_URL`, no inter-service JWTs, and no `standardwebhooks` callback round-trips over the same Postgres database.
- Uses `agent-sandbox`'s native Kubernetes API (`Sandbox`, `SandboxTemplate`, `SandboxWarmPool`, `SandboxClaim`) and `sandboxd` / `sandbox-router` directly instead of building a redundant ConnectRPC/Protobuf wrapper in front of them.
- Simplifies inbound webhooks ([ADR 0010](../0010-inbound-webhooks-and-event-dispatch/ADR.md)) because webhook verification and `execution_jobs` enqueueing happen atomically in one Postgres transaction.
- Keeps `libs/difflab-sandbox` and the sandbox tables cleanly decoupled so a worker Deployment of the same image or a standalone service can still be extracted later if scale or compliance requires it.

##### Cons

- The `difflab-web` Kubernetes `ServiceAccount` holds namespace-scoped RBAC to manage `Sandbox`, `SandboxClaim`, and `Job` objects inside the dedicated `difflab-sandboxes` namespace (mitigated by strict namespace-scoped RBAC, non-root gVisor/Kata sandbox pods with `automountServiceAccountToken: false`, and egress `NetworkPolicy`).
- Rolling `difflab-web` deploys briefly disconnect active outbound local-runner streams (mitigated by lease heartbeats and automatic CLI reconnect).
- `kubernetes-sigs/agent-sandbox`'s TypeScript SDK (`agentic-sandbox-client`) is not yet published on public npm, so Difflab maintains a thin `@kubernetes/client-node` wrapper (or pinned vendor build) until publication.

#### Option 1B: Dedicated TypeScript and Bun ConnectRPC Service in `difflab-io/difflab` (Rejected)

Build a separate `apps/difflab-sandbox-api` ConnectRPC service behind `proto/sandbox/v1/*.proto` communicating with `difflab-web` over `h2c` and signed `standardwebhooks` callbacks while sharing Postgres.

##### Pros

- Removes Kubernetes RBAC completely from `difflab-web` (`automountServiceAccountToken: false`).
- Isolates outbound runner streams from `difflab-web` rolling deploys.
- Enforces a versioned Protobuf network contract for a future Go rewrite or external consumers.

##### Cons

- Duplicates `agent-sandbox`'s own Kubernetes API, warm-pool claiming, and `sandboxd` ConnectRPC daemon behind a thin custom RPC pass-through over the same Postgres database.
- Adds a second ~80 to 120 MB Bun container, Protobuf codegen, inter-service JWT secrets, and signed callback retry machinery before there is a second consumer or Go rewrite.

#### Option 1C: Separate External Repository in Go (Rejected)

##### Pros

- Uses the official Go `sigs.k8s.io/agent-sandbox/clients/go/sandbox` SDK natively with lower memory per pod.

##### Cons

- Requires cross-repository releases, SDK publishing, and a second CLI binary before a standalone product exists.

### Axis 2: Local Isolated Sandboxes (`kind` vs. Custom Docker Driver)

```mermaid
flowchart TD
  Axis2["Axis 2: Local Isolated Sandbox Runtime"]
  Axis2 -->|"Chosen: zero extra driver, 100% K8s parity"| Opt2A["Host Worktrees + Local kind K8s"]
  Axis2 -->|"Rejected: separate Docker driver & drift"| Opt2B["Custom Docker CLI/Socket Driver"]
```

#### Option 2A: Host Worktrees for Zero-Container Local Work + `kind` for Local Isolated Sandboxes (Chosen)

Drop the custom `docker` sandbox runtime driver completely. Developers who want fast local execution without containers use `host` worktrees (`difflab sandbox up` via `herdr`/`tmux`, plus zero-Docker `difflab server up`). Developers and CI needing isolated containerized sandboxes locally run a `kind` (or OrbStack/k3s) Kubernetes cluster with the **exact same** `k8s-job` and `agent-sandbox` drivers used in production.

##### Pros

- Deletes all custom Docker CLI/socket spawning, container-label orphan sweeping, and bind-mount code (`docker.ts`), leaving only `host` and Kubernetes (`k8s-job` / `agent-sandbox`).
- Never mounts `/var/run/docker.sock` into `difflab-web`.
- Gives 100% local-to-production parity: local `kind` exercises the real K8s manifests, `securityContext`, PVCs, TTL GC, and RBAC used on enterprise K8s and hosted GKE.
- Simplifies test boundaries cleanly: `difflab` tests **local-only** and **`kind`**, while `cloudvoyant/difflab-io` tests **live GCP GKE**.

##### Cons

- Local containerized sandboxes require running a local K8s cluster (`kind`, OrbStack K8s, or `k3s`, ~500 MB to 1 GB RAM) rather than a bare `docker run`.
- Developers cannot isolate a laptop runner in a plain container without `kind` (they choose either local `host` worktrees or a `kind`/remote K8s cluster).

#### Option 2B: Maintain a Custom `docker` Sandbox Driver Alongside Kubernetes (Rejected)

Keep a third compute driver (`docker.ts`) for `difflab sandbox up --sandbox=docker` and `SANDBOX_RUNTIME=docker` in Docker Compose.

##### Pros

- Lighter than `kind` for single-container laptop isolation without a Kubernetes cluster.

##### Cons

- Duplicates container lifecycle, env filtering, log-tail capture, and orphan cleanup outside Kubernetes.
- Creates local-vs-K8s behavior drift and forces mounting `/var/run/docker.sock` when run server-side.

### Axis 3: Deployment Packaging

#### Option 3A: Standard OCI Containers, Local `kind`/Compose Dev, and Kubernetes Docs (Chosen)

Build `apps/difflab-web` with `@sveltejs/adapter-node` only. Ship multi-arch (`linux/amd64`, `linux/arm64`) non-root OCI containers (`10001:10001`, zero `sshd`, zero inbound ports) for `difflab-web` (with `/api/healthz`, `/api/readyz`, and graceful `SIGTERM` shutdown) and `difflab-sandbox-runner` (Debian Slim `oven/bun:1.4.2-slim` glibc base with preinstalled `mise` + `curl`/`git`/`bash`/`tmux`/`tar`/`xz-utils`/`ca-certificates` and non-interactive defaults `MISE_YES=1`, `MISE_TRUSTED_CONFIG_PATHS=/workspace`, and shims on `PATH`), published to GitHub Container Registry (`ghcr.io/difflab-io/difflab-web` and `ghcr.io/difflab-io/difflab-sandbox-runner`) via Premise's `[tasks.publish]` / `[tasks."publish:rc"]` hooks (with full SemVer + floating major/minor/`latest` tags on stable and prerelease + `rc` tags on RC, bridged by a thin GitHub Actions `publish-containers` job until native Premise OCI publishing lands in `CLO-304`). Provide local `kind` / `docker-compose.yml` dev workflows (Postgres + Apache-2.0 VersityGW) and short Kubernetes contract docs for enterprise clusters. Deploy hosted SaaS (`cloudvoyant/difflab-io`) with OpenBase Kubernetes primitives (`Cluster`, `Service`, and `SandboxPool`).

##### Pros

- Runs the same single server container across local `kind`, enterprise Kubernetes, and hosted SaaS.
- Lets enterprise platform teams plug containers into Terraform, Pulumi, Kustomize, or ArgoCD without fighting custom Helm charts.
- Removes Vercel limits, split WebSocket proxies, GCE VMs, and Helm maintenance.

##### Cons

- Drops Vercel serverless hosting and defers an official Helm chart.

#### Option 3B: Keep Both Vercel and Official Helm Charts (Rejected)

##### Pros

- Supports Vercel hosting and `helm install`.

##### Cons

- Keeps Vercel WebSocket limits and duplicates deployment logic across Vercel, Pulumi, and Helm.

## Decision Outcome

Difflab adopts options 1A, 2A, and 3A. Difflab becomes a single-server, container-first Kubernetes platform (`difflab-web`) backed by a single refactored `libs/difflab-sandbox` library. Remote and local-isolated sandboxes run exclusively on Kubernetes (`kubernetes-sigs/agent-sandbox` and zero-CRD `k8s-job` — using `kind` locally and GKE/BYO clusters remotely), while zero-container laptop runners run directly on `host` worktrees (`difflab sandbox up`). All GCE, Vercel, custom Docker driver, legacy WS hub, and SSH User CA code is deleted. Existing `libs/difflab-db` packaging stays unchanged, and OIDC identities are decoupled via `user_oidc_identities`.

### 1. Target Architecture and Package Boundaries

```mermaid
flowchart TD
  subgraph Client["Client"]
    Browser["Web Browser"]
    CLI["difflab-cli"]
    LocalRunner["Local Runner (host worktree)"]
  end

  subgraph Server["Single Server"]
    Web["difflab-web (+ libs/difflab-sandbox)"]
  end

  subgraph Infra["Infra"]
    K8sPlatform["K8s Cluster (kind / BYO K8s / OpenBase GKE)"]
    SandboxCompute["K8s Sandboxes (agent-sandbox gVisor / k8s-job)"]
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
  LocalRunner -->|"Outbound HTTPS + SSE"| Web

  Web -->|"OCI container + Gateway API"| K8sPlatform
  Web -->|"K8s API: SandboxClaim / Job (no SSH)"| SandboxCompute
  Web -->|"pg + S3 API (local / BYO)"| SelfHostedData
  Web -->|"pg TLS (hosted SaaS)"| Neon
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
    CLI["apps/difflab-cli"]
  end

  subgraph Libraries["Libraries"]
    SandboxLib["libs/difflab-sandbox"]
    DB["libs/difflab-db"]
  end

  Web -->|"control + k8s drivers + wake-bus"| SandboxLib
  Web -->|"core + sandbox tables"| DB
  CLI -->|"runner daemon + mux + harness"| SandboxLib
  CLI -->|"local store"| DB
  CLI -->|"HTTPS sync + runner endpoints"| Web
```

Removed from `difflab-io/difflab`: `libs/difflab-gce-sandbox-provider`, `@sveltejs/adapter-vercel`, custom Docker sandbox driver (`docker.ts`), legacy WebSocket runner hub (`ws-hub.ts`), legacy provider scripts/webhooks (`provider/*`), and all SSH User CA / remote SSH code (`ssh.ts`, `ssh-pool.ts`). Only **local host** (`host`) and **Kubernetes** (`agent-sandbox` and `k8s-job`) sandboxes remain. Zero-Docker local `difflab server up` stays supported.

### 2. `libs/difflab-sandbox` Architecture and Public API

All sandbox contracts, Kubernetes drivers, wakeup transport, runner daemon, and orchestration logic live inside one cohesive package (`libs/difflab-sandbox`), keeping `apps/difflab-web/src/lib/server/api/services/sandboxes.ts` and `apps/difflab-cli/src/commands/sandbox.ts` thin.

```mermaid
flowchart TD
  subgraph WebApp["apps/difflab-web"]
    WebRoutes["API & SSE Routes / WebhookService"]
  end

  subgraph CLIApp["apps/difflab-cli"]
    CLICmd["difflab sandbox up / down"]
  end

  subgraph Lib["libs/difflab-sandbox"]
    Core["src/core/\nContracts & Types\n(defineSandboxRuntime, defineMuxAdapter,\ndefineCodingHarnessAdapter, defineWakeBus)"]
    Control["src/control/\nSandboxOrchestrator\n(dispatch, claim, heartbeat,\ncomplete, cancel, release)"]
    Drivers["src/drivers/\nK8s Drivers Only\n(agent-sandbox.ts, k8s-job.ts, env-filter.ts)"]
    Wake["src/wake-bus/\nPostgresWakeBus & InMemoryWakeBus"]
    Runner["src/runner/\nSandboxRunnerDaemon\n+ mux (herdr, tmux, none)\n+ harness orchestrator"]
  end

  WebRoutes --> Control
  Control --> Core
  Control --> Drivers
  Control --> Wake
  CLICmd --> Runner
  Runner --> Core
```

#### Module Layout (`libs/difflab-sandbox/src/`)

- `src/core/`: Pure contracts and types using Vite-style `define*` factories (`defineSandboxRuntime`, `defineMuxAdapter`, `defineCodingHarnessAdapter`, `defineWakeBus`) and base error hierarchy (`DifflabSandboxError`, `SandboxRuntimeError`, `SandboxAuthError`).
- `src/drivers/`: Kubernetes-only compute drivers sharing `@kubernetes/client-node` (`KubeConfig.loadFromDefault()`, which automatically uses `KUBECONFIG` for local `kind` and the pod `ServiceAccount` in-cluster on enterprise K8s / GKE):
  - `agent-sandbox.ts`: `createAgentSandboxRuntime(opts)` manages `agents.x-k8s.io/v1alpha1` `Sandbox` / `SandboxClaim` against `SandboxTemplate` / `SandboxWarmPool` (supporting PVC hibernate/resume, `RuntimeClass` `gvisor` | `kata` | `default`, and adopting `kubernetes-sigs/agent-sandbox`'s `agentic-sandbox-client` + `sandboxd` / `sandbox-router` once published on npm).
  - `k8s-job.ts`: `createK8sJobSandboxRuntime(opts)` manages zero-CRD `batch/v1` `Job` pods (`backoffLimit: 0`, `activeDeadlineSeconds`, `ttlSecondsAfterFinished`, non-root, `automountServiceAccountToken: false`).
  - `env-filter.ts`: Strips control-plane secrets (`DATABASE_URL`, `OIDC_*`, JWT signing keys) before injecting env into any PodSpec.
- `src/wake-bus/`: `PostgresWakeBus` (`LISTEN/NOTIFY`) for multi-replica K8s/Postgres deployments, `InMemoryWakeBus` for zero-Docker local SQLite mode and tests, and a clean seam for NATS JetStream later.
- `src/control/`: `createSandboxOrchestrator({ db, runtime, wakeBus })` encapsulates `dispatchJob` (idempotency + active dedupe + user-only local routing + K8s fallback), `claimJob` (`FOR UPDATE SKIP LOCKED`), `heartbeatJob` (`lease_token` fencing), `completeJob` (atomic `flow_runs` + Metrics upsert + SSE `NOTIFY`), `cancelJob`, and `listSandboxes` / `releaseSandbox`.
- `src/runner/`: `SandboxRunnerDaemon` (outbound HTTP/SSE client with reconnect, heartbeats, fencing kill, phase-boundary `difflab sync`, and failure `log_tail`) paired with `mux/` (`herdr`, `tmux`, `none`) and `harness/orchestrator.ts`. Used both persistently on developer laptops (`difflab sandbox up`) and in `--once` mode inside ephemeral K8s sandbox pods.

#### Core TypeScript Contracts

```ts
export type ExecutionEnvironment = 'local' | 'remote'

// Local workstation runners use 'host'.
// Kubernetes sandboxes (local kind, BYO K8s, and hosted GKE) use 'k8s-job' | 'agent-sandbox'.
export type SandboxRuntimeKind = 'host' | 'k8s-job' | 'agent-sandbox'
export type K8sSandboxRuntimeKind = Exclude<SandboxRuntimeKind, 'host'>

export interface SandboxRuntime {
  kind(): K8sSandboxRuntimeKind
  acquire(req: AcquireSandboxRequest): Promise<SandboxHandle>
  status(externalRef: string): Promise<SandboxStatusInfo>
  release(externalRef: string, options?: { readonly hibernate?: boolean }): Promise<void>
}

export interface WakeBus {
  publish(channel: string, payload: Uint8Array): Promise<void>
  subscribe(channel: string, handler: (payload: Uint8Array) => void): Promise<() => Promise<void>>
  close(): Promise<void>
}

export interface SandboxOrchestrator {
  dispatchJob(req: DispatchJobRequest): Promise<DispatchJobResult>
  claimJob(req: ClaimJobRequest): Promise<ClaimedJob | null>
  heartbeatJob(req: HeartbeatJobRequest): Promise<HeartbeatResult>
  completeJob(req: CompleteJobRequest): Promise<void>
  cancelJob(req: CancelJobRequest): Promise<void>
  listSandboxes(orgId: string): Promise<SandboxRecord[]>
  releaseSandbox(orgId: string, sandboxId: string, options?: { hibernate?: boolean }): Promise<void>
}
```

#### How the Three Environments Wire `libs/difflab-sandbox`

Every environment uses the exact same orchestration contract and CLI binary — only the database, `WakeBus`, and Kubernetes config change:

| Dimension | 1. Local Only (Zero-Container Workstation) | 2. Local Kubernetes (`kind` Dev & Repo E2E) | 3. Hosted SaaS (Live GCP GKE) & Enterprise K8s |
| --- | --- | --- | --- |
| Primary repo / owner | `difflab-io/difflab` | `difflab-io/difflab` | `cloudvoyant/difflab-io` (GKE) / customer cluster |
| Web server & DB | `difflab server up` (`DIFFLAB_MODE=local`, `$DIFFLAB_HOME/local.sqlite`) or remote `difflab-web` | `difflab-web` + Postgres + VersityGW (in `kind` or Compose pointing at `kind`) | `difflab-web` + Neon/BYO Postgres + GCS/S3 |
| `SandboxRuntime` driver | None (`runtime = null`; local `host` runners only) | `createK8sJobSandboxRuntime` or `createAgentSandboxRuntime` via `KUBECONFIG` | `createAgentSandboxRuntime` (gVisor/Kata) or `createK8sJobSandboxRuntime` via in-cluster `ServiceAccount` |
| Isolation boundary | Local OS user + git worktree (`herdr` / `tmux`) | `kind` pod (non-root, zero SSH, `automountServiceAccountToken: false`, `NetworkPolicy`) | gVisor (`SandboxPool`) or Kata pod, non-root, `automountServiceAccountToken: false`, egress `NetworkPolicy` |
| Runner daemon mode | Persistent `difflab sandbox up` (`environment: 'local'`, `runtime_kind: 'host'`, user-owned only) | In-pod `--once` runner (or `sandboxd` via `sandbox-router`) | In-pod `--once` runner (or `sandboxd` via `sandbox-router`) |
| `WakeBus` | `InMemoryWakeBus` (local mode) or `PostgresWakeBus` (when attached to remote `difflab-web`) | `PostgresWakeBus` (`LISTEN/NOTIFY`) | `PostgresWakeBus` (`LISTEN/NOTIFY`, NATS seam) |
| Where it is tested | `difflab` unit/integration + local SQLite E2E (zero Docker/K8s) | `difflab` `kind` E2E (`k8s-job` + `agent-sandbox` + live LLM) | `cloudvoyant/difflab-io` live GCP GKE preview & `dev` E2E |

### 3. Data Model and Storage

#### What Is Stored Where

```mermaid
flowchart TD
  subgraph Clients["Writers"]
    CLI["difflab-cli"]
    Web["difflab-web"]
    Pod["K8s Sandbox Pod"]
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
  Web -->|"pg + RLS (runners, sandboxes, jobs)"| SandboxPG
  Web -->|"difflab-storage (artifact blobs)"| ObjStore
  Pod -->|"Repo checkout + build cache (hibernate/resume)"| PVC
```

#### PostgreSQL Database Schema

Core web tables and sandbox tables share `organization_id` and `workspace_id` values with no cross-domain SQL joins. Keeping sandbox tables cleanly separated preserves the option to extract a dedicated worker or service later without schema rewrites.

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
    text runtime_kind "host | k8s-job | agent-sandbox"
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
    text runtime_kind "host | k8s-job | agent-sandbox"
    text mux_backend "herdr | tmux | none"
    int max_concurrency
    timestamp presence_expires_at
  }
  SANDBOXES {
    uuid id PK
    uuid organization_id
    uuid workspace_id
    text environment "remote"
    text runtime_kind "k8s-job | agent-sandbox"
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
  }
```

Core web tables also keep `users`, `user_oidc_identities` (`UNIQUE (oidc_issuer, oidc_sub)` decoupled from internal `users.id` UUIDs), `organization_members`, `teams`, `git_remotes`, `flow_run_model_usage`, `bot_principals`, `user_external_identities`, `webhook_trigger_rules`, `webhook_deliveries`, and database-seeded catalog tables (`agent_catalog`, `harness_catalog`, `model_pricing_catalog`). Local CLI SQLite (`$DIFFLAB_HOME/local.sqlite`) stores only the local repo registry, local artifact index, unsynced `flow_runs` with model usage, and user preferences.

### 4. Job Queue, Deduplication, and Runner Flows

Postgres (`execution_jobs`) stores the job queue so Difflab needs no Redis or external message broker.

#### New Dispatch Request, Deduplication, and Routing

```mermaid
flowchart TD
  Req["New Dispatch Request"] --> Idem{"Same idempotency_key already seen?"}
  Idem -->|"Yes (retry or double-click)"| ReturnExisting["Return existing job_id (no duplicate)"]
  Idem -->|"No"| ActiveCheck{"Active job exists for same dedupe_key?"}
  ActiveCheck -->|"Yes (overlapping run)"| ReturnActive["Return existing active job (deduped)"]
  ActiveCheck -->|"No"| SaveJob["Save new job as Queued in Postgres"]
  SaveJob --> Route{"User-owned job & local allowed?"}
  Route -->|"Yes: user has online laptop"| WakeLocal["Signal that user's laptop runner"]
  WakeLocal --> Picked{"Picked up in grace window?"}
  Picked -->|"Yes"| RunLocal["Runs on user's laptop (host)"]
  Picked -->|"No (auto mode)"| StartRemote["Acquire isolated K8s sandbox"]
  Route -->|"No (org-wide / webhook / remote)"| StartRemote
  StartRemote --> RunRemote["Runs in K8s sandbox pod (kind / BYO / GKE)"]
```

Postgres enforces both duplicate guards with unique constraints so concurrent requests cannot race:

- Retry deduplication (`idempotency_key`): Every dispatch sends an idempotency key (a token that makes retries safe). A `UNIQUE (organization_id, idempotency_key)` constraint blocks duplicate inserts and returns the original `job_id`.
- Overlapping-run deduplication (`dedupe_key`): Callers can send a target key such as workspace, PR, and flow name. A partial unique index on active rows (`queued`, `leased`, `running`) returns the active `job_id` instead of starting an overlapping sandbox.
- User-only local routing: A local laptop runner belongs to one `(organization_id, user_id)` pair. It picks up a job only when `job.target_user_id` matches its `user_id`. Jobs with `target_user_id = NULL` never run on developer laptops and go directly to Kubernetes sandboxes.
- Local-first spill: When `target_user_id` is set and `target_environment` is `auto`, `difflab-web` wakes that user's online laptop runner through `WakeBus` (`LISTEN/NOTIFY`, with a slow fallback poll). If no laptop picks up the job within the grace window, `difflab-web` acquires a Kubernetes sandbox via `libs/difflab-sandbox`.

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

  InProgress --> Completed: Finished (update flow_runs)
  InProgress --> Failed: Job errored (update flow_runs)
  InProgress --> Canceled: User cancels (stop runner / delete sandbox)
  InProgress --> Queued: Runner stopped responding (re-queue)
  InProgress --> Interrupted: Retries exhausted
```

- Single-runner pickup: When two runners ask for work at the same time, Postgres locks the row for the first runner and skips it for the second (`SELECT ... FOR UPDATE SKIP LOCKED`). Two runners never execute the same job.
- Heartbeats and fencing (blocking stale runners): Each running job renews its hold (`lease_expires_at`: 5 minutes local, 2 minutes remote) with periodic heartbeat calls. If a laptop sleeps or a pod crashes, the hold expires and Difflab re-queues the job for a Kubernetes sandbox with a new `lease_token`. If the old laptop wakes up with its old token, the heartbeat endpoint returns `job.fenced` so the laptop kills its stale local process.

#### Local Workstation Flow (`environment: local`, `runtime_kind: host`)

```mermaid
sequenceDiagram
  participant Web as "difflab-web"
  participant PG as "Postgres"
  participant Laptop as "Laptop Runner (host worktree)"

  Laptop->>Web: Register runner + open SSE assignments stream
  Web->>PG: Save job (Queued) + NOTIFY waiting runners
  Web->>PG: Reserve job for 1 runner (FOR UPDATE SKIP LOCKED)
  Web-->>Laptop: Push job assignment (with sync_token)
  Note over Laptop: Runs in local git worktree (herdr / tmux)
  Laptop->>Web: Heartbeat (still alive + current phase)
  Web->>PG: Update job + flow_runs + NOTIFY browser SSE
  Laptop->>Web: HTTPS difflab sync at phase boundaries (FLOW.md + logs.jsonl)
  Laptop->>Web: Complete job (exit status, usage, failure log tail)
  Web->>PG: Mark job Completed, save flow_runs & Metrics + NOTIFY SSE
```

#### Kubernetes Sandbox Flow (`environment: remote`, `runtime_kind: agent-sandbox | k8s-job`)

Applies identically to local `kind`, enterprise BYO K8s, and hosted GCP GKE:

```mermaid
sequenceDiagram
  participant Web as "difflab-web (+ libs/difflab-sandbox)"
  participant PG as "Postgres"
  participant K8s as "K8s API (kind / BYO / GKE)"
  participant Pod as "K8s Sandbox Pod"

  Web->>PG: Save job (Queued)
  Note over Web: No online local runner with free capacity
  Web->>K8s: Create SandboxClaim / Sandbox or batch/v1 Job
  K8s-->>Pod: Start or claim isolated pod (gVisor/Kata/non-root, zero SSH)
  Note over Pod: Runs flow (outbound runner --once or sandboxd via sandbox-router)
  Pod->>Web: Heartbeat (still alive + current phase)
  Web->>PG: Update job + flow_runs + NOTIFY browser SSE
  Pod->>Web: HTTPS difflab sync at phase boundaries (FLOW.md + logs.jsonl)
  Pod->>Web: Complete job (exit status, usage, failure log tail)
  Web->>K8s: Hibernate / release SandboxClaim or let Job TTL GC
  Web->>PG: Mark job Completed, save flow_runs & Metrics + NOTIFY SSE
```

#### Live Status Tracking (SSE + HTTP POST + `WakeBus`, Replacing `ws-hub.ts`)

The legacy WebSocket hub (`ws-hub.ts`) required custom Node HTTP `upgrade` hooks, manual ping/pong framing, and an in-memory socket map limited to one server instance — and only served runner messages, not live browser status. Because Difflab does not stream interactive SSH/PTY terminals, traffic is asymmetric: occasional structured writes from runners (`POST`) and low-volume server-to-client state pushes (**SSE**, `text/event-stream`). Replacing `ws-hub.ts` with standard HTTP `POST` + SSE + `WakeBus` (`PostgresWakeBus` via `LISTEN/NOTIFY` in K8s/Postgres, `InMemoryWakeBus` in zero-Docker local mode) supports **both** live browser status and instant runner wakeups across multiple `difflab-web` replicas with zero `ws` library and zero Redis.

```mermaid
flowchart TD
  subgraph Sources["Status Producers"]
    Agent["Runner (Laptop host or K8s pod)"]
    K8sCtrl["libs/difflab-sandbox (K8s state)"]
  end

  subgraph WebA["difflab-web Replica A"]
    RunnerPOST["POST /runners/heartbeat & /complete"]
    SyncAPI["POST /api/workspaces/:key/sync"]
    WakeA["WakeBus (PUBLISH / LISTEN)"]
    SSEA["SSE Streams on Replica A"]
  end

  subgraph Data["Postgres & Object Storage"]
    PG["Postgres: execution_jobs, flow_runs,\nrunners, sandboxes + NOTIFY"]
    ObjStore["Object Storage: FLOW.md & logs.jsonl"]
  end

  subgraph WebB["difflab-web Replica B"]
    WakeB["WakeBus (LISTEN)"]
    SSEB["SSE Streams on Replica B"]
  end

  subgraph Subscribers["Live Clients"]
    BrowserA["Browser EventSource (/api/flows/events)"]
    BrowserB["Browser EventSource (/api/sandboxes/events)"]
    LaptopSSE["Laptop Runner SSE (/api/sandboxes/runners/stream)"]
  end

  Agent -->|"POST heartbeat (phase) / complete (log_tail)"| RunnerPOST
  Agent -->|"upload phase artifacts & logs.jsonl"| SyncAPI
  SyncAPI -->|"store artifacts"| ObjStore
  RunnerPOST -->|"1 tx: update job + flow_runs"| PG
  K8sCtrl -->|"update sandbox status"| PG
  RunnerPOST -->|"publish lightweight event"| WakeA
  WakeA -->|"Postgres NOTIFY"| PG
  PG -->|"LISTEN fan-out"| WakeA
  PG -->|"LISTEN fan-out"| WakeB
  WakeA --> SSEA
  WakeB --> SSEB
  SSEA -->|"SSE push"| BrowserA
  SSEB -->|"SSE push"| BrowserB
  SSEB -->|"SSE job.assigned / job.cancel"| LaptopSSE
```

##### How `WakeBus` and Live Status Work End-to-End

`WakeBus` is **not** a separate broker or service; it is a small 3-method pub/sub interface (`publish`, `subscribe`, `close`) inside `libs/difflab-sandbox` that acts as an instant doorbell between `difflab-web` replicas using the **same Postgres database** the app already uses (Neon Postgres on hosted SaaS, local Postgres in `kind`, or the customer's Postgres in enterprise K8s) — or an in-memory JS listener set (`InMemoryWakeBus`) in single-process zero-Docker local SQLite mode. Postgres tables (`execution_jobs`, `flow_runs`, `runners`, `sandboxes`) remain the sole durable source of truth; `WakeBus` only avoids tight polling loops.

1. **Atomic state write + publish:** Whenever a job is queued, claimed, heartbeated with a new `current_phase`, completed, failed, or canceled — or when a runner registers/expires or a K8s `Sandbox`/`Job` transitions state — the handling `difflab-web` replica commits the change to Postgres (`execution_jobs`, `flow_runs`, `runners`, or `sandboxes`) and publishes a small JSON envelope (`< 1 KB`, well below Postgres's 8 KB `NOTIFY` payload limit) via `pg_notify('difflab_events', ...)`.
2. **Multi-replica fan-out (no Redis) and Neon Postgres rules:** Every `difflab-web` pod fans matching events from `PostgresWakeBus` (`LISTEN difflab_events`) out to its connected SSE clients in memory. Because Neon Postgres's `-pooler` endpoint runs PgBouncer in transaction mode (which does not support session-level `LISTEN`), `PostgresWakeBus` follows three rules:
   - **Direct connection for `LISTEN`:** The dedicated listener client uses `DATABASE_DIRECT_URL` (no `-pooler` suffix; falling back to `DATABASE_URL` when unpooled). Normal queries and `pg_notify(...)` work over either pooled or direct URLs.
   - **Lazy `LISTEN` for scale-to-zero:** A pod opens its single direct `LISTEN` connection only while it has at least one active SSE subscriber (browser or laptop runner) and closes it when subscribers drop to `0`, allowing idle `dev` and `preview-*` Neon branches to auto-suspend cleanly.
   - **Auto-reconnect:** If Neon suspends or resizes the compute and drops the socket, `PostgresWakeBus` reconnects with backoff and re-issues `LISTEN difflab_events`.
3. **Scoped SSE streams and event types:**
   - `GET /api/flows/events` (browser, OIDC session auth, filtered to caller's `organization_id` and optional `workspace_id`): pushes `flow.status` (`queued` | `leased` | `running` | `completed` | `failed` | `canceled` | `interrupted`), `flow.phase` (`current_phase`, latest synced artifact revision), and `flow.completed` (final status, usage summary, and bounded failure `log_tail`).
   - `GET /api/sandboxes/events` (browser, OIDC session auth, filtered to caller's `organization_id`): pushes `runner.status` (`online` | `draining` | `offline`, `active_jobs`) and `sandbox.status` (`provisioning` | `ready` | `hibernated` | `terminated`).
   - `GET /api/sandboxes/runners/stream` (laptop runner, scoped runner JWT, filtered strictly to `(organization_id, user_id)`): pushes `job.assigned` (waking the runner to call `POST /claim`) and `job.cancel` (stopping a running local job immediately).
4. **Keepalives, proxy safety, and reconnect hydration:** Every SSE route sends an SSE comment heartbeat (`: keepalive\n\n`) every 25 seconds so HTTP/2, Envoy Gateway, and Knative Serving keep connections alive cleanly (up to their 3600-second stream limit). Because `PostgresWakeBus` is fire-and-forget (ephemeral), clients treat Postgres as the source of truth: on initial connect and on every automatic `EventSource` or runner SSE reconnect (for example after a rolling `difflab-web` deploy), the client re-fetches current `flow_runs` / `runners` / `sandboxes` state from HTTP endpoints, and runners also keep a slow fallback poll (15s) so no job or status transition is ever missed.
5. **Phase-boundary logs and future live log streaming:** Full logs (`FLOW.md` and structured UTC `logs.jsonl`, with backward-compatible reading of legacy `logs.txt`) are uploaded via `difflab sync` at each phase boundary and surfaced immediately alongside `flow.phase` SSE updates. On failure or timeout, `POST /complete` attaches a bounded `log_tail` snippet (last ~100 lines) so users see why a run failed without cluster access. Real-time character-level log streaming remains deferred until OpenBase defines event-driven streaming primitives or Difflab wires `agent-sandbox`'s `sandboxd` streaming through `sandbox-router`.

#### HTTP and SSE Endpoints on `difflab-web`

- Sandbox and job management (`/api/sandboxes`, `/api/sandboxes/:id/release`, `/api/sandboxes/jobs`, `/api/sandboxes/jobs/:id/cancel`): Authenticated user/org endpoints that call `libs/difflab-sandbox`'s `SandboxOrchestrator`.
- Outbound runner endpoints (`/api/sandboxes/runners/register`, `/api/sandboxes/runners/stream`, `/api/sandboxes/runners/claim`, `/api/sandboxes/runners/heartbeat`, `/api/sandboxes/runners/complete`): Authenticated with scoped runner JWTs for `difflab sandbox up` (laptop `host`) and K8s `--once` pods.
- Browser status streams (`GET /api/flows/events`, `GET /api/sandboxes/events`): Authenticated SSE (`text/event-stream`) routes pushing live flow status, phase progress, and runner updates across replicas via Postgres `LISTEN/NOTIFY`.
- Health probes (`GET /api/healthz`, `GET /api/readyz`): Plain HTTP liveness and readiness probes on `difflab-web`.

### 5. Environment Configuration

```sh
# apps/difflab-web (Postgres K8s/kind container-first; local SQLite via difflab server up)
DATABASE_URL=postgres://...
DATABASE_DIRECT_URL=postgres://... # optional; defaults to DATABASE_URL (set only when DATABASE_URL uses a transaction-mode pooler like Neon -pooler)
DIFFLAB_PUBLIC_URL=https://difflab.example.com
DIFFLAB_LOG=info
DIFFLAB_LOG_FORMAT=jsonl
DIFFLAB_ALERT_WEBHOOK_URL=https://hooks.slack.com/services/... # optional alert webhook
DIFFLAB_AUTH_PROVIDER=oidc
OIDC_ISSUER_URL=https://idp.example.com
OIDC_CLIENT_ID=...
OIDC_CLIENT_SECRET=...
DIFFLAB_STORAGE_PROVIDER=s3 # s3 | gcs
SANDBOX_RUNTIME=agent-sandbox # agent-sandbox | k8s-job (unset in DIFFLAB_MODE=local)
SANDBOX_NAMESPACE=difflab-sandboxes
SANDBOX_RUNTIME_CLASS=gvisor # gvisor (GKE) | kata (self-hosted) | default (kind)
SANDBOX_TEMPLATE_NAME=difflab-sandbox-default # optional agent-sandbox SandboxTemplate / WarmPool
SANDBOX_RUNNER_JWT_SECRET=...
```

### 6. Deployment Topologies

- **Environment 1 — Local Only (Zero-Container Workstation):** `apps/difflab-cli` and `difflab server up` (`DIFFLAB_MODE=local`) run with `libs/difflab-db` (`$DIFFLAB_HOME/local.sqlite`), `.difflab/` files, and optional `host` runners (`herdr`/`tmux`). Zero Docker or Kubernetes required.
- **Environment 2 — Local Kubernetes (`kind`) & OSS Self-Hosting (BYO Postgres):** Runs `difflab-web`, VersityGW (or BYO S3/GCS), and real Kubernetes sandboxes (`k8s-job` or `agent-sandbox`) against a local `kind` cluster (`KUBECONFIG`), with optional laptop `difflab sandbox up` (`host`). Replaces the custom Docker sandbox driver with full K8s parity. OSS packaging requires only standard PostgreSQL 15+ (zero vendor-specific extensions): self-hosters can either use the bundled dev Postgres container or point `DATABASE_URL` directly at any bring-your-own Postgres (RDS, Cloud SQL, Supabase, Neon, or in-cluster Postgres; `DATABASE_DIRECT_URL` is optional and needed only behind a transaction-mode pooler).
- **Environment 3 — Enterprise Kubernetes & Hosted SaaS (`cloudvoyant/difflab-io` on Live GCP GKE):**
  - Enterprise BYO K8s runs the same single `difflab-web` container against any customer PostgreSQL 15+ (`DATABASE_URL`, plus optional `DATABASE_DIRECT_URL` if pooled) and S3/GCS object storage, with namespace-scoped RBAC on `difflab-sandboxes` using `agent-sandbox` (with `SandboxTemplate` / `SandboxWarmPool` / `SandboxClaim`) or zero-CRD `k8s-job`.
  - Hosted SaaS (`cloudvoyant/difflab-io`) adopts dedicated GCP project `difflab-io` (`850911899305`) in `infra/shared` via OpenBase `gcp.NewProject` (`SkipArtifactRegistry: true`, `ManagedProject: &gcp.ManagedProjectConfig{ImportProjectID: "difflab-io"}`, `ClusterLogs: &gcp.ClusterLogsConfig{}` — keeping GCS buckets, Secret Manager secrets, and routed `difflab-io-*` Cloud Logging pod logs in `difflab-io`), while either pushing unreleased submodule OCI builds (`difflab-web`, `difflab-sandbox-runner`) to the inherited shared platform Docker Artifact Registry (`us-east1-docker.pkg.dev/devops-466002/cloudvoyant-docker-registry`, adopted in `cloudvoyant/platform` / `devops-466002`) or pulling/mirroring released pinned tags from GHCR (`ghcr.io/difflab-io/difflab-web`, `ghcr.io/difflab-io/difflab-sandbox-runner`), and deploying `difflab-web` and a gVisor `k8s.NewSandboxPool` in one `difflab-io-<env>` namespace on the shared `devops-466002` OpenBase GKE cluster (`minScale: 1` on `dev`/`stage`/`prod`, `minScale: 0` with Envoy preview protection on `preview-*`, with a 1-line switch to a dedicated `difflab-io` GKE cluster later), backed by Neon Postgres, Workload Identity GCS, and a dedicated `Difflab` org inside the shared `cloudvoyant.io` Kinde Business (`auth.cloudvoyant.io`) strictly for customer authentication. Staff edge authentication on `*.based.cloudvoyant.io` (separate from legacy Cloud Run on `gcp.cloudvoyant.io`) uses Envoy Gateway `InternalAuth` with Google Workspace Internal OIDC (`https://accounts.google.com`, `OIDCRedirectURL: https://auth.based.cloudvoyant.io/oauth2/callback`, `OIDCCookieDomain: based.cloudvoyant.io`, stored in `devops-466002` Secret Manager `platform-internal-oidc`).

### 7. Security, Zero-SSH, and Observability

- No SSH into remote sandboxes: Difflab removes its SSH User CA and never runs `sshd` or opens inbound SSH ports in sandbox pods. Operators use phase-boundary `difflab sync` logs, SSE status updates, and cancel/release controls instead.
- User-only laptop isolation: Local `host` runners accept only jobs that match their own `(organization_id, user_id)`. Org-wide webhooks and teammate jobs never touch a developer's laptop.
- Scoped Kubernetes RBAC and pod isolation: `difflab-web`'s Kubernetes `ServiceAccount` is restricted by a `Role` bound strictly to the `difflab-sandboxes` namespace (`agents.x-k8s.io` `sandboxes`/`sandboxclaims`, `batch/v1` `jobs`), with no cluster-wide or secret-read permissions. Remote sandbox pods run non-root under gVisor or Kata with `automountServiceAccountToken: false` and egress `NetworkPolicy` blocking cloud metadata IPs (`169.254.169.254`) and unauthorized namespaces. Database URLs, OIDC secrets, and signing keys never enter sandbox containers. If a future enterprise requirement demands zero Kubernetes RBAC on the web pod, `libs/difflab-sandbox` and the sandbox tables can move into a dedicated worker Deployment without schema changes.
- Product-ejection auth safeguard: Difflab uses a dedicated `Difflab` org inside the shared `cloudvoyant.io` Kinde Business (`auth.cloudvoyant.io`) strictly for customer authentication. Internal `users.id` is always a Difflab-generated UUID decoupled from `(oidc_issuer, oidc_sub)` in `user_oidc_identities`, with `email_verified`-gated re-linking on issuer cutover (zero foreign-key migration to a standalone Difflab Kinde Business, Better Auth, OpenBase `based auth` `P-CLO-145`, or any OIDC IdP). Org and role authorization stays strictly in Difflab Postgres (`organizations`, `organization_members`, `teams`).
- Edge preview auth: OpenBase Envoy Gateway `SecurityPolicy` protects hosted `preview-*` stacks on `*.based.cloudvoyant.io` via Google Workspace Internal OIDC (`https://accounts.google.com`, `OIDCRedirectURL: https://auth.based.cloudvoyant.io/oauth2/callback`, `OIDCCookieDomain: based.cloudvoyant.io`, stored in `devops-466002` Secret Manager `platform-internal-oidc`) while allowing `PublicPaths` (`/api/webhooks/`, `/api/sandboxes/runners/`, `/api/healthz`).
- Cloud Logging observability: `difflab-web` emits JSONL wide-event logs (`logx.ts`, `DIFFLAB_LOG=info`, `DIFFLAB_LOG_FORMAT=jsonl`) with `x-request-id` correlation across dispatch, runner heartbeats, and job completion. Failure events (`sandbox.acquire_failed`, `sandbox.job_failed`, `sandbox.job_fenced`) feed Cloud Logging alerts and optional `DIFFLAB_ALERT_WEBHOOK_URL` posts.

### 8. Verification Ownership

Testing splits cleanly by repository and environment — with **zero** custom Docker sandbox tests:

- **OpenBase (`cloudvoyant/openbase`, `P-CLO-123`):** Owns Kubernetes and gVisor infrastructure isolation, `NetworkPolicy`, `ResourceQuota`, Workload Identity, and live GKE orphan cleanup.
- **Difflab (`difflab-io/difflab`, `P-DIFF-137` — Local Only + `kind`):**
  - **Local-only suite (zero Docker/K8s):** Offline CLI/MCP, `difflab server up` (`local.sqlite`), hydrated 6-tab UI + scope selectors, and local `host` runner flows (concurrent 2-runner `SKIP LOCKED` race, reconnect, stale-lease fencing, mid-run cancel, non-zero exit with `log_tail`).
  - **Local `kind` suite (real K8s):** Full runs on **both** `k8s-job` and `agent-sandbox` (`Sandbox` / `SandboxClaim` PVC hibernate and resume, secret stripping, phase-boundary sync, cancel, idle TTL cleanup, zero orphan pods) plus one live LLM flow (`DIFFLAB_E2E_LIVE_LLM=1`) updating `flow_runs` and Metrics.
- **Hosted SaaS (`cloudvoyant/difflab-io` — Live GCP GKE):**
  - Live `dev` and `preview-*` runs on GCP GKE with AgentMail OTP login, Workload Identity GCS, Cloud Logging JSONL queries, and a live LLM flow on the gVisor `SandboxPool`.

### Positive Consequences

- Keeps Difflab self-contained in one repository, one server container (`difflab-web`), one sandbox library (`libs/difflab-sandbox`), and one CLI binary (`difflab-cli`).
- Eliminates both the custom ConnectRPC sandbox service and the custom Docker sandbox driver: `difflab` runs and tests **local `host`** and **`kind` K8s**, while `difflab-io` runs and tests **live GCP GKE** with 100% shared Kubernetes code.
- Uses `kubernetes-sigs/agent-sandbox`'s native K8s API (`Sandbox`, `SandboxTemplate`, `SandboxWarmPool`, `SandboxClaim`) and `sandboxd`/`sandbox-router` directly instead of duplicating them behind a custom RPC/callback hop.
- Deletes Vercel adapters, GCE sandbox code (`libs/difflab-gce-sandbox-provider`), custom Docker driver, legacy WS runner hub, and SSH User CA completely while keeping zero-Docker `difflab server up` and existing `libs/difflab-db` stores working.
- Simplifies webhook-to-sandbox dispatch into one atomic Postgres transaction inside `difflab-web`.

### Negative Consequences

- `difflab-web`'s Kubernetes `ServiceAccount` requires namespace-scoped RBAC for the `difflab-sandboxes` namespace instead of running with `automountServiceAccountToken: false`.
- Local containerized sandboxes require a lightweight local K8s cluster (`kind`, OrbStack K8s, or `k3s`, ~500 MB to 1 GB RAM) instead of bare `docker run`.
- Rolling `difflab-web` deployments briefly interrupt open outbound local-runner streams (requiring automatic CLI reconnect).
- `kubernetes-sigs/agent-sandbox`'s official TypeScript client (`clients/typescript/agentic-sandbox-client`) is not yet published on public npm, requiring a thin `@kubernetes/client-node` adapter (or vendored pin) in `libs/difflab-sandbox` until npm publication.

### Open Unknowns

- Whether to vendor/pin `kubernetes-sigs/agent-sandbox`'s `clients/typescript/agentic-sandbox-client` immediately (to use `sandboxd` `commands.run`/`files` over `sandbox-router`) or keep `@kubernetes/client-node` `CustomObjectsApi` with phase-boundary `difflab sync` until the TypeScript SDK publishes to npm.
- Whether high-frequency `difflab-web` deployments eventually warrant running a second worker Deployment of the same `difflab-web` image to isolate runner streams and namespace RBAC without introducing ConnectRPC.

## Decision History

- `2026-12-27`: Aligned with OpenBase ADR 0001 and ADR 0002 (3-primitive `libs/components/k8s` API, Envoy preview protection, and unified `Links`). Status remains `proposed`.
- `2026-12-28`: Adopted dedicated TS/Bun ConnectRPC `apps/difflab-sandbox-api` inside `difflab-io/difflab`, removed remote SSH, unified `environment` (`local` | `remote`) and `runtime_kind` (`host` | `docker` | `k8s-job` | `agent-sandbox`), added Postgres deduplication (`idempotency_key` and `dedupe_key`), and simplified prose and diagrams. Status remains `proposed`.
- `2026-12-31`: Dropped the database-package split axis (old outcome: split `libs/difflab-db` into separate PostgreSQL and SQLite packages; new outcome: keep `libs/difflab-db` unchanged and scope this ADR strictly to sandbox orchestration, OIDC identity decoupling, and Kubernetes-first deployment, because zero-Docker `difflab server up` stays supported and splitting duplicated ~1,500 lines of Kysely queries without payoff). Status remains `proposed`.
- `2026-12-31`: Dropped both the dedicated ConnectRPC sandbox service and the custom Docker sandbox driver (old outcome: separate `apps/difflab-sandbox-api` behind `proto/sandbox/v1` with signed callbacks plus a `docker` runtime driver; new outcome: single refactored `libs/difflab-sandbox` in-process inside `difflab-web` with only `host` local worktrees and Kubernetes `agent-sandbox` / `k8s-job` drivers across three environments — local-only, local `kind` K8s, and live GCP GKE / enterprise K8s). Reason and evidence: `kubernetes-sigs/agent-sandbox` already provides declarative CRDs (`Sandbox`, `SandboxTemplate`, `SandboxWarmPool`, `SandboxClaim`), `sandbox-router`, `sandboxd`, and official client SDKs (`clients/typescript/agentic-sandbox-client`, Go, Python), and `kind` eliminates custom Docker container driver drift so `difflab` tests local-only and `kind` while `difflab-io` tests live GCP GKE. Status remains `proposed`.

## References

- Upstream Kubernetes Agent Sandbox: [kubernetes-sigs/agent-sandbox](https://github.com/kubernetes-sigs/agent-sandbox) (`Sandbox`, `SandboxClaim`, `SandboxWarmPool`, `sandbox-router`, `sandboxd`, and `clients/typescript/agentic-sandbox-client`)
- Companion webhook decision: [ADR 0010](../0010-inbound-webhooks-and-event-dispatch/ADR.md)
- Companion OpenBase ADR 0001: `cloudvoyant/openbase:adr/0001-kubernetes-primitives-and-gke-cluster/ADR.md`
- Companion OpenBase Solution Architecture: `cloudvoyant/openbase:adr/0001-kubernetes-primitives-and-gke-cluster/solution-architecture.md`
- Companion OpenBase ADR 0002: `cloudvoyant/openbase:adr/0002-unified-component-contracts-branchfrom-links-visibility/ADR.md`
- System architecture overview: [docs/architecture/index.md](../../docs/architecture/index.md)
- Related backlog item: [DIFF-423](https://linear.app/cloudvoyant/issue/DIFF-423/unify-embedded-difflab-web-entrypoint-resolution-across-local-and)
- Prior sandbox runner decision: [ADR 0008](../0008-sandbox-runner-daemon/ADR.md)
