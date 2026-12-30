# `libs/sandbox`

Zero-SSH `SandboxRuntime` drivers (`agent-sandbox`, `k8s-job`, `docker`), PostgreSQL `LISTEN/NOTIFY` `WakeBus` (with NATS JetStream seam), ConnectRPC `sandbox.v1` generated SDK/clients, HS256 service/runner JWT helpers, `standardwebhooks` callback signing/verification, and the outbound `ConnectSandboxRunner` daemon.

## Subpath Exports

| Subpath | Purpose |
| :-- | :-- |
| `sandbox` | Core types, `SandboxRuntime` / `WakeBus` contracts, Docker driver, env secret filter, JWT/callback auth, alerts, ConnectRPC clients |
| `sandbox/gen` | Generated `proto/sandbox/v1` Protobuf/ConnectRPC descriptors and enum mappers |
| `sandbox/drivers/docker` | Shared server-side and client-side zero-SSH Docker runtime and disposable job container runner |
| `sandbox/drivers/k8s` | Server-only Kubernetes drivers (`k8s-job` via `BatchV1Api` and `agent-sandbox` via `CustomObjectsApi` + gVisor/Kata) |
| `sandbox/wake-bus` | `PostgresWakeBus` (`LISTEN/NOTIFY`) and `InMemoryWakeBus` |
| `sandbox/runner` | Outbound ConnectRPC runner daemon (`ConnectSandboxRunner`) for `difflab sandbox up [--sandbox=host | docker]` |

## Architecture

See [docs/architecture/sandbox/index.md](../../docs/architecture/sandbox/index.md).
