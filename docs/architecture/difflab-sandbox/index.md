# Difflab Sandbox: software architecture

## Overview

`libs/difflab-sandbox` provides local workstation utilities for `apps/difflab-cli`: terminal multiplexer adapters (`HerdrMuxAdapter` and `TmuxMuxAdapter`), coding harness stream-JSON orchestration (`HarnessOrchestrator`), local workstation bootstrapping (`mise.toml`, `fnox.toml`, `starship`), local Docker workstation reuse, and control-plane dispatch helpers (`SandboxService`). Remote sandbox provisioning, zero-SSH runtime drivers (`agent-sandbox`, `k8s-job`, `docker`), and outbound ConnectRPC runner daemons live in `libs/sandbox` and `apps/difflab-sandbox-api`. Legacy GCE (`libs/difflab-gce-sandbox-provider`), WebSocket runner hub (`ws-hub.ts`), `SandboxProvider` adapters, and SSH User CA transport (`ssh.ts`) have been removed.

## Requirement

### Functional

- Local developer workflows can launch flows inside local `herdr` or `tmux` sessions or a local Docker workstation container without SSH.
- Coding harness invocation, live stream-JSON formatting, `conversationId` capture, and post-run interactive handoff stay unified across `agy`, `claude`, `codex`, `opencode`, `pi`, and `cursor`.
- CLI commands can queue remote or local-first flows to `apps/difflab-web` (`POST /api/sandboxes/dispatch`), inspect local ConnectRPC runner status, stop detached runners, and clean finished local mux tabs.

### Non-Functional

- Library logs use minimal `@logtape/logtape` loggers via `createLibLogger(['difflab', 'sandbox'])` without configuring sinks.
- `apps/difflab-web` has zero dependency on `libs/difflab-sandbox` or `ws`; web control-plane orchestration depends solely on `libs/sandbox` ConnectRPC clients.

## Design

### Components and Responsibilities

```mermaid
flowchart LR
  CLI["apps/difflab-cli"] --> Service["SandboxService<br/>(src/service.ts)"]
  Service --> Mux["mux/{herdr,tmux}.ts"]
  Service --> Harness["harness/orchestrator.ts"]
  Service --> Bootstrap["bootstrap.ts / docker.ts / workstation.ts"]
  Service --> ConnectRunner["libs/sandbox (ConnectSandboxRunner PID/cleanup)"]
```

- `src/errors.ts`: defines `DifflabSandboxError`, `SandboxMuxError`, and `SandboxHarnessError`.
- `src/workstation.ts`: defines `DIFFLAB_FLOWS_SESSION`, mandatory workstation tool list, opaque `mise.toml` merge, safe session/window normalization, and local mux attach builders.
- `src/mux/`: defines `MuxAdapter`, `HerdrMuxAdapter`, and `TmuxMuxAdapter` for local `difflab-flows` session management.
- `src/harness/`: defines `HarnessOrchestrator` for stream-JSON logging, `conversationId` capture, and blocking `difflab sync`.
- `src/bootstrap.ts` & `src/docker.ts`: implement `difflab sandbox bootstrap` and local Docker workstation containers with zero SSH or User CA configuration.
- `src/service.ts`: exposes class-based `SandboxService` consumed by thin CLI commands in `apps/difflab-cli`.

## References

- ConnectRPC sandbox runtime library: [../sandbox/index.md](../sandbox/index.md)
- ConnectRPC sandbox service: [../difflab-sandbox-api/index.md](../difflab-sandbox-api/index.md)
- ADR 0009: [../../../adr/0009-sandbox-connectrpc-service-and-persistence-split/ADR.md](../../../adr/0009-sandbox-connectrpc-service-and-persistence-split/ADR.md)
- CLI consumer: [../difflab-cli/index.md](../difflab-cli/index.md)
