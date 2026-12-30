# Sandbox Runtime Library (`libs/sandbox`): software architecture

## Overview

`libs/sandbox` provides Difflab's zero-SSH sandbox runtime drivers, ConnectRPC `sandbox.v1` client/generated descriptors, `WakeBus` pub/sub wakeup abstraction, strict container secret filtering, and the outbound ConnectRPC runner daemon shared by `apps/difflab-sandbox-api`, `apps/difflab-web`, and `apps/difflab-cli`. All dependencies use permissive `Apache-2.0`, `MIT`, or `BSD` licenses.

## Requirement

- Execute remote and local isolated workloads with zero SSH, zero `sshd`, zero inbound container ports, and zero leakage of control-plane secrets (`DATABASE_URL`, `OIDC_*`, `SESSION_SECRET`, `DIFFLAB_RUNNER_TOKEN`, `SANDBOX_*_SECRET`).
- Keep `@kubernetes/client-node` isolated under `sandbox/drivers/k8s` so CLI (`apps/difflab-cli`) and web (`apps/difflab-web`) bundles never import Kubernetes SDKs.
- Guarantee zero orphan containers on job completion, `CancelJob`, stale lease fencing (`job.fenced`), or runner shutdown.

## Design

```mermaid
flowchart TD
  Proto["proto/sandbox/v1/*.proto"] -->|"buf generate (protoc-gen-es)"| Gen["sandbox/gen"]
  Gen --> Client["sandbox/client (ConnectRPC + x-request-id)"]
  Gen --> Runner["sandbox/runner (ConnectSandboxRunner)"]
  EnvFilter["drivers/env-filter (secret denylist)"] --> Docker["sandbox/drivers/docker"]
  EnvFilter --> K8s["sandbox/drivers/k8s (k8s-job + agent-sandbox)"]
  Runner --> Docker
  PG["PostgreSQL LISTEN/NOTIFY"] --> WakeBus["sandbox/wake-bus (NATS JetStream seam)"]
```

- `SandboxRuntime` defines `kind()`, `acquire()`, `status()`, and `release()` implemented by `createDockerSandboxRuntime`, `createK8sJobSandboxRuntime` (`BatchV1Api`), and `createAgentSandboxRuntime` (`CustomObjectsApi` with `runtimeClassName: gvisor | kata` and PVC hibernate/resume).
- `WakeBus` abstracts `publish()`, `subscribe()`, and `close()` over PostgreSQL `LISTEN/NOTIFY` (`PostgresWakeBus`) while exposing a clean seam for NATS JetStream later.
- `ConnectSandboxRunner` maintains an outbound `WatchAssignments` stream with exponential-backoff reconnects, heartbeats active leases, enforces immediate process-group or Docker container kill on `job.fenced` or `CancelJob`, and sends bounded failure `log_tail` snippets in `CompleteJob`.

## References

- ADR 0009: [../../../adr/0009-sandbox-connectrpc-service-and-persistence-split/ADR.md](../../../adr/0009-sandbox-connectrpc-service-and-persistence-split/ADR.md)
- Protobuf contract: [../../../proto/sandbox/v1/README.md](../../../proto/sandbox/v1/README.md)
- Sandbox API service: [../difflab-sandbox-api/index.md](../difflab-sandbox-api/index.md)
