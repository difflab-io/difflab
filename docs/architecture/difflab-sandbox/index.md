# Difflab Sandbox: software architecture

## Overview

`libs/difflab-sandbox` is Difflab's single sandbox orchestration and execution library. It powers both local developer workstation runs (`host` git worktrees via `herdr` or `tmux`) and Kubernetes remote sandboxes (`kubernetes-sigs/agent-sandbox` and zero-CRD `batch/v1` `k8s-job`) directly inside `difflab-web` and `difflab-cli` without a separate RPC service, custom Docker sandbox driver, WebSocket hub, or remote SSH access.

Explicit non-goals: remote SSH or `sshd` access, custom Docker CLI/socket sandbox drivers (local containerized dev uses `kind` with the real Kubernetes drivers), cloud-specific VM providers (GCE), and real-time character-level log streaming (deferred until OpenBase streaming primitives or `agent-sandbox` `sandboxd` integration).

## Requirement

### Functional

- Run autonomous flows across two orthogonal execution environments: local developer workstations (`host` worktrees) and Kubernetes sandboxes (`agent-sandbox` and `k8s-job`), with zero cloud-vendor VM lock-in.
- Deduplicate retried dispatches by `idempotency_key` and prevent overlapping runs on the same target by active `dedupe_key`.
- Enforce strict user-only local runner isolation so developer laptops claim only jobs targeted at their own `(organization_id, user_id)`, while org-wide or webhook jobs route straight to Kubernetes sandboxes.
- Guarantee single-runner pickup under concurrent claims, fence stale leases immediately so waking laptops terminate superseded work, and release or hibernate Kubernetes sandboxes on completion or cancellation.
- Deliver live flow status, phase progress, and runner wakeups across multiple `difflab-web` replicas over HTTP `POST` and Server-Sent Events (SSE) backed by Postgres `LISTEN`/`NOTIFY`, falling back to in-memory fan-out in zero-Docker local SQLite mode.
- Unify coding harness execution (`agy`, `claude`, `codex`, `opencode`, `pi`, `cursor`), phase-boundary `difflab sync`, token/cost capture, and bounded failure `log_tail` across persistent laptop runners and ephemeral (`--once`) Kubernetes pod runs.

### Non-Functional

- Kubernetes sandbox pods run non-root with `automountServiceAccountToken: false`, zero inbound ports, zero `sshd`, and stripped control-plane secrets (`DATABASE_URL`, `OIDC_*`, signing keys).
- `difflab-web` requires only namespace-scoped Kubernetes RBAC restricted to the sandbox namespace (`difflab-sandboxes`), with zero cluster-wide or secret-read permissions.
- Managed Postgres scale-to-zero (such as Neon) stays intact: `LISTEN` connects lazily only when active SSE subscribers exist and disconnects at zero subscribers, using an optional direct URL (`DATABASE_DIRECT_URL`) when `DATABASE_URL` points at a transaction-mode pooler.
- Library diagnostics use minimal `@logtape/logtape` loggers (`createLibLogger(['difflab', 'sandbox', ...])`) without configuring sinks, while canonical failure events (`sandbox.acquire_failed`, `sandbox.job_failed`, `sandbox.job_fenced`) emit structured logs and optional webhook alerts.

## Design

### Components and Responsibilities

```mermaid
flowchart TD
  Web["apps/difflab-web\n(API, SSE & Webhooks)"] --> Control["src/control/\nSandboxOrchestrator"]
  Web --> Drivers["src/drivers/\nk8s.ts + env-filter.ts"]
  Web --> Wake["src/wake-bus/\nPostgresWakeBus / InMemoryWakeBus"]
  CLI["apps/difflab-cli\n(difflab sandbox & flow)"] --> Service["src/service.ts\nSandboxService"]
  Service --> Daemon["src/daemon.ts\nSandboxRunnerDaemon"]
  Control --> Core["src/core/\nContracts & Types"]
  Control --> Drivers
  Control --> Wake
  Drivers --> Core
  Daemon --> Mux["src/mux/\nherdr & tmux adapters"]
  Daemon --> Harness["src/harness/\nHarnessOrchestrator"]
  Drivers --> K8sAPI["Kubernetes API\n(kind / BYO K8s / GKE)"]
```

- `src/core/`: defines Vite-style contract factories (`defineSandboxRuntime`, `defineMuxAdapter`, `defineWakeBus`), shared execution types (`ExecutionEnvironment`, `SandboxRuntimeKind`, `SandboxRuntime`, `WakeBus`), and mux session/window normalization helpers.
- `src/drivers/`: implements Kubernetes-only compute drivers (`createAgentSandboxRuntime` for `agents.x-k8s.io/v1alpha1` `Sandbox`/`SandboxClaim` with gVisor or Kata, `createK8sJobSandboxRuntime` for zero-CRD `batch/v1` `Job`, and `createK8sSandboxRuntimeFromEnv`) plus `filterSandboxContainerEnv` secret stripping.
- `src/wake-bus/`: implements `PostgresWakeBus` (lazy `LISTEN`/`NOTIFY` with optional direct URL and auto-reconnect) and `InMemoryWakeBus` (single-process local SQLite mode and unit tests).
- `src/control/`: implements `SandboxOrchestrator` (`createSandboxOrchestrator`) coordinating Postgres `idempotency_key`/`dedupe_key` enqueueing, `FOR UPDATE SKIP LOCKED` claims, `lease_token` fencing, K8s acquire/release, atomic `flow_runs`/Metrics updates, and `WakeBus` SSE publishing.
- `src/auth.ts` and `src/alerts.ts`: sign/verify scoped HS256 runner JWTs (`difflab-sandbox-runner`) and emit canonical failure events with optional `DIFFLAB_ALERT_WEBHOOK_URL` notifications.
- `src/daemon.ts`, `src/mux/`, `src/harness/`, and `src/service.ts`: implement the outbound HTTP/SSE `SandboxRunnerDaemon`, `herdr`/`tmux` worktree adapters, `HarnessOrchestrator`, and thin CLI `SandboxService`.

### Data and Control Flow

```mermaid
sequenceDiagram
  participant Web as "difflab-web (Replica A)"
  participant PG as "Postgres (Neon / BYO / kind)"
  participant K8s as "K8s API (agent-sandbox / k8s-job)"
  participant Runner as "Runner (Laptop host or K8s pod)"
  participant WebB as "difflab-web (Replica B)"

  Web->>PG: Enqueue job (idempotency_key + active dedupe_key)
  alt Local user runner online
    Web->>PG: NOTIFY difflab_sandbox_wake (job.assigned)
    PG-->>WebB: LISTEN fan-out to runner SSE stream
    WebB-->>Runner: SSE job.assigned
  else Remote Kubernetes fallback
    Web->>K8s: Create SandboxClaim / Sandbox or batch/v1 Job
    K8s-->>Runner: Start isolated pod (--once, non-root, zero SSH)
  end
  Runner->>Web: POST /claim (FOR UPDATE SKIP LOCKED)
  Runner->>Web: POST /heartbeat (lease_token + current_phase)
  Web->>PG: Update job + flow_runs + NOTIFY difflab_web_events
  PG-->>WebB: LISTEN fan-out to browser SSE streams
  Runner->>Web: HTTPS difflab sync (FLOW.md + logs.jsonl)
  Runner->>Web: POST /complete (exit status, usage, bounded log_tail)
  Web->>K8s: Hibernate (agent-sandbox) or release (k8s-job)
  Web->>PG: Commit flow_runs & Metrics + NOTIFY flow.completed
```

### Interfaces and Contracts

```ts
export type ExecutionEnvironment = 'local' | 'remote'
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
```

Package entry points:

- `difflab-sandbox`: unified public API (drivers, orchestrator, WakeBus, runner daemon, mux/harness, auth, alerts, errors).
- `difflab-sandbox/core`: pure contracts and `define*` helpers.
- `difflab-sandbox/drivers`: Kubernetes runtime drivers and env secret filter.
- `difflab-sandbox/control`: `SandboxOrchestrator` and `boundLogTail`.
- `difflab-sandbox/wake-bus`: `PostgresWakeBus`, `InMemoryWakeBus`, and payload codecs.
- `difflab-sandbox/errors`: `DifflabSandboxError` hierarchy (`SandboxRuntimeError`, `SandboxAuthError`, `SandboxLeaseConflictError`, `SandboxMuxError`, `SandboxHarnessError`, `SandboxDaemonError`).

## Implementation

### Three-Environment Wiring Matrix

| Dimension | 1. Local Only (Workstation) | 2. Local Kubernetes (`kind`) | 3. Hosted GKE & Enterprise BYO K8s |
| --- | --- | --- | --- |
| Primary test repo | `difflab-io/difflab` | `difflab-io/difflab` | `cloudvoyant/difflab-io` / customer cluster |
| Server & DB | `difflab server up` (`local.sqlite`) or remote `difflab-web` | `difflab-web` + local Postgres + VersityGW | `difflab-web` + Neon/BYO Postgres + GCS/S3 |
| `SandboxRuntime` | `null` (`host` worktrees only) | `k8s-job` or `agent-sandbox` via `KUBECONFIG` | `agent-sandbox` (gVisor/Kata) or `k8s-job` via in-cluster `ServiceAccount` |
| `WakeBus` | `InMemoryWakeBus` | `PostgresWakeBus` (`LISTEN`/`NOTIFY`) | `PostgresWakeBus` (`DATABASE_DIRECT_URL ?? DIRECT_URL ?? DATABASE_URL`, lazy `LISTEN`) |
| Runner mode | Persistent `difflab sandbox up` (`host`, `herdr`/`tmux`) | Ephemeral `--once` pod runner | Ephemeral `--once` pod runner |

### Operational Invariants

- **Lazy `LISTEN` and BYO Postgres:** `PostgresWakeBus` resolves its single `LISTEN` connection via `DATABASE_DIRECT_URL ?? DIRECT_URL ?? DATABASE_URL` (working zero-config with OpenBase `neon.Database.Link()`, which injects `DATABASE_URL` and `DIRECT_URL`), connects only while active SSE subscribers exist, closes at `0` subscribers so idle Neon computes auto-suspend, and auto-reconnects with backoff on compute suspend/resize. Because `NOTIFY` is ephemeral, runners keep a 15-second fallback claim poll and browsers re-fetch DB state on SSE reconnect.
- **Official `agent-sandbox` SDK seam:** `kubernetes-sigs/agent-sandbox` provides `clients/typescript/agentic-sandbox-client` (Apache-2.0) in-repo but not yet on public npm. `src/drivers/k8s.ts` keeps `@kubernetes/client-node` behind `SandboxRuntime` so Difflab can adopt `agentic-sandbox-client` (`SandboxClaim` + `sandboxd` / `sandbox-router`) without changing callers.
- **Unified persistent and ephemeral runner loop:** Both laptop `difflab sandbox up` and K8s `--once` pods run the same `SandboxRunnerDaemon` HTTP/SSE loop. Ephemeral `--once` caps concurrency to `1`, sets `postRun: 'exit'`, waits up to `claimTimeoutMs`, completes one job with blocking final sync, and exits cleanly.

## References

- ADR 0009 (In-process Kubernetes sandbox orchestration): [../../../adr/0009-sandbox-connectrpc-service-and-persistence-split/ADR.md](../../../adr/0009-sandbox-connectrpc-service-and-persistence-split/ADR.md)
- ADR 0010 (Inbound webhooks and dispatch): [../../../adr/0010-inbound-webhooks-and-event-dispatch/ADR.md](../../../adr/0010-inbound-webhooks-and-event-dispatch/ADR.md)
- Upstream Kubernetes Agent Sandbox: [kubernetes-sigs/agent-sandbox](https://github.com/kubernetes-sigs/agent-sandbox)
- CLI consumer: [../difflab-cli/index.md](../difflab-cli/index.md)
