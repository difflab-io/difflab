# Difflab Sandbox: software architecture

## Overview

`libs/difflab-sandbox` is Difflab's shared sandbox orchestration library. It owns the outbound runner daemon (`SandboxRunnerDaemon`), terminal multiplexer adapters (`HerdrMuxAdapter` and `TmuxMuxAdapter`), coding harness adapters and stream-JSON orchestrator (`HarnessOrchestrator`), workstation bootstrap helpers, and the canonical zero-fork `SandboxProvider` contract plus reusable HMAC HTTP webhook server (`createSandboxProviderHandler`). Cloud-vendor compute SDKs live in separate packages such as `libs/difflab-gce-sandbox-provider`.

## Requirement

### Functional

- Local developer machines and remote sandboxes run the same outbound `SandboxRunnerDaemon` against `/api/sandboxes/runners/ws` with automatic HTTP fallback on `426`/`501`.
- Persistent workers execute up to `maxConcurrency` concurrent flows asynchronously inside a dedicated `difflab-flows` mux session, while ephemeral workers (`--once`) run one job synchronously with blocking final sync and clean exit.
- Coding harness invocation, live stream-JSON formatting, `conversationId` capture, and optional post-run interactive resume (`resume-interactive` vs `exit`) are unified across `agy`, `claude`, `codex`, `opencode`, `pi`, and `cursor`.
- `difflab-web` and external compute providers share one `SandboxProvider` interface and HMAC-SHA256 webhook contract without importing cloud vendor SDKs into `difflab-web`.

### Non-Functional

- Library logs use minimal `@logtape/logtape` loggers via `createLibLogger(['difflab', 'sandbox'])` without configuring sinks.
- Stale leases (`409` or `job.fenced`) terminate the active local process group immediately and skip final sync so a waking machine never overwrites remote progress.
- Every flow run leaves structured, inspectable local logs (`events.jsonl`, `output.log`, `meta.json`, `exit.json`) pruned by `runner.cleanup`.

## Design

### Components and Responsibilities

```mermaid
flowchart LR
  CLI["apps/difflab-cli"] --> Service["SandboxService<br/>(src/service.ts)"]
  Web["apps/difflab-web"] --> ProviderContract["provider/contract + adapters<br/>(webhook, script, ssh-pool)"]
  Web --> Workstation["workstation.ts<br/>(DIFFLAB_FLOWS_SESSION, mise merge)"]
  GcePkg["libs/difflab-gce-sandbox-provider"] --> HttpServer["provider/http-server.ts<br/>(createSandboxProviderHandler)"]
  Service --> Daemon["SandboxRunnerDaemon<br/>(src/daemon.ts)"]
  Service --> Mux["mux/{herdr,tmux}.ts"]
  Service --> Harness["harness/orchestrator.ts"]
  Service --> Bootstrap["bootstrap.ts / docker.ts / ssh.ts"]
  Daemon --> Mux
  Daemon --> Harness
```

- `src/errors.ts`: defines `DifflabSandboxError` and typed provider, mux, harness, and daemon error subclasses.
- `src/workstation.ts`: defines `DIFFLAB_FLOWS_SESSION`, mandatory workstation tool list, opaque `mise.toml` merge, safe session/window normalization, and mux attach builders.
- `src/provider/`: defines the canonical `SandboxProvider` contract, HMAC signing helpers, `WebhookSandboxProvider`, `ScriptSandboxProvider`, `SshPoolSandboxProvider`, and `createSandboxProviderHandler`.
- `src/mux/`: defines `MuxAdapter`, `HerdrMuxAdapter` (parent project workspace + nested Git worktrees in `difflab-flows`), and `TmuxMuxAdapter` (Git worktrees under `runner.worktreesDir` + `<repo>/<label>` windows with `remain-on-exit on`).
- `src/harness/`: defines `CodingHarnessAdapter`, concrete adapters (`agy`, `claude`, `codex`, `opencode`, `pi`, `cursor`), and `HarnessOrchestrator`.
- `src/daemon.ts`: implements `SandboxRunnerDaemon` for persistent and ephemeral (`--once`) execution over WebSocket with HTTP fallback, lease heartbeats, fencing, drift bootstrap, PID lifecycle, and window/log cleanup.
- `src/service.ts`: exposes class-based `SandboxService` consumed by thin CLI commands in `apps/difflab-cli`.

### Data and Control Flow

1. `SandboxRunnerDaemon.start()` connects to `/api/sandboxes/runners/ws` (or falls back to HTTP `/register` + `/claim` on `426`/`501`) and registers capacity, mux backend, and environment (`local` or `remote`).
2. On `job.assign`, the daemon resolves the target repository under `runner.projectsDir`, prepares `$DIFFLAB_HOME/runners/jobs/<jobId>/`, and launches `difflab sandbox run-harness` inside a new `difflab-flows` Herdr worktree tab or Tmux `<repo>/<label>` window.
3. `HarnessOrchestrator` streams JSON events to `events.jsonl` and formatted human output to `output.log`, captures `conversationId` into `meta.json`, runs a blocking final `difflab sync`, writes `exit.json`, and either hands off to interactive resume (persistent mode) or exits (ephemeral mode).
4. The daemon watches `exit.json`, reports `job.complete` or `job.fail`, applies `runner.cleanup` (`ok:` / `fail:` labels and retention limits), and releases the slot.

### Interfaces and Contracts

```ts
export const DIFFLAB_FLOWS_SESSION = 'difflab-flows'
export interface SandboxProvider {
  readonly kind: SandboxProviderKind
  acquire(input: ProviderAcquireInput): Promise<ProviderAcquireResult>
  status(externalId: string): Promise<'ready' | 'stopped' | 'missing'>
  release(externalId: string): Promise<void>
}
export function createSandboxProviderHandler(options: {
  readonly provider: SandboxProvider
  readonly signingSecret: string
}): (request: Request) => Promise<Response>
```

## Implementation

### Unified Persistent and Ephemeral Runner Loop

Both persistent workstations (`difflab sandbox up`) and ephemeral jobs (`difflab sandbox up --once`) execute the exact same registration, lease heartbeat, harness launch, and fencing code paths. Ephemeral mode simply caps concurrency to `1`, overrides `postRun` to `'exit'`, waits for at most `claimTimeoutMs`, completes one job synchronously, disconnects cleanly, and exits.

## References

- ADR 0008: [../../../adr/0008-sandbox-runner-daemon/ADR.md](../../../adr/0008-sandbox-runner-daemon/ADR.md)
- GCE compute provider: [../difflab-gce-sandbox-provider/index.md](../difflab-gce-sandbox-provider/index.md)
- CLI consumer: [../difflab-cli/index.md](../difflab-cli/index.md)
