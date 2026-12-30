# `proto/sandbox/v1` ConnectRPC Contract

Versioned Protobuf v3 contract defining the isolated service boundary between `apps/difflab-web`, `apps/difflab-sandbox-api`, and `apps/difflab-cli`.

## Services

| Service | RPCs | Callers |
| :-- | :-- | :-- |
| `sandbox.v1.ExecutionService` | `DispatchJob`, `GetJob`, `CancelJob` | `difflab-web` (service JWT) |
| `sandbox.v1.SandboxService` | `ListSandboxes`, `AcquireSandbox`, `ReleaseSandbox` | `difflab-web` (service JWT) |
| `sandbox.v1.RunnerService` | `ListRunners`, `RevokeRunner`, `RegisterRunner`, `WatchAssignments` (server stream), `ClaimJob`, `HeartbeatJob`, `CompleteJob` | `difflab-web` (list/revoke) and outbound `difflab sandbox up` runners (runner JWT) |

Live `StreamSandboxLogs` is intentionally omitted until OpenBase defines event-driven streaming primitives. Operators observe runs through signed `standardwebhooks` state/phase callbacks, browser SSE (`GET /api/flows/events`, `GET /api/sandboxes/events`), phase-boundary `difflab sync`, and bounded failure `log_tail`.

## Unified Orthogonal Execution Model

Every runner, sandbox, and job carries two orthogonal dimensions:

- `ExecutionEnvironment`: `EXECUTION_ENVIRONMENT_LOCAL` (`local`) or `EXECUTION_ENVIRONMENT_REMOTE` (`remote`)
- `SandboxRuntimeKind`: `host` (`local` only), `docker` (`local` or `remote`), `k8s-job` (`remote` zero-CRD Kubernetes BatchV1), or `agent-sandbox` (`remote` `kubernetes-sigs/agent-sandbox` with gVisor/Kata)

## Code Generation

Lint and regenerate TypeScript ConnectRPC descriptors into `libs/sandbox/src/gen/`:

```bash
mise run //libs/sandbox:codegen
mise run //libs/sandbox:codegen:check
```
