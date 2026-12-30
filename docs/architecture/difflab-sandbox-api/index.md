# Difflab Sandbox API (`apps/difflab-sandbox-api`): software architecture

## Overview

`apps/difflab-sandbox-api` is Difflab's isolated TypeScript/Bun ConnectRPC control plane for remote sandbox provisioning and outbound runner orchestration. It has zero direct imports from `apps/difflab-web` internals, uses isolated PostgreSQL tables (`execution_runners`, `execution_sandboxes`, `execution_jobs`) with zero cross-domain joins, and enforces zero SSH into remote sandboxes.

## Requirement

- Serve `sandbox.v1.ExecutionService`, `sandbox.v1.SandboxService`, and `sandbox.v1.RunnerService` over `h2c` and HTTP/1.1 Connect alongside plain HTTP `/healthz` and `/readyz` probes and graceful `SIGTERM` draining.
- Guarantee retry deduplication via `UNIQUE (organization_id, idempotency_key)` and overlapping-run deduplication via partial `UNIQUE (organization_id, dedupe_key) WHERE status IN ('queued', 'leased', 'running')`.
- Guarantee atomic single-runner pickup via PostgreSQL `FOR UPDATE SKIP LOCKED`, strict user-owned local runner isolation (`job.target_user_id = runner.user_id`; `NULL` routes straight to remote sandboxes), and split-brain fencing via `lease_token` (`job.fenced`).
- Deliver signed `standardwebhooks` state, phase, and completion callbacks (with bounded failure `log_tail`, 5xx backoff retries, and `callback_status`/`callback_attempts`/`callback_last_error` audit columns), JSONL wide events with `x-request-id`, canonical failure events, and optional `DIFFLAB_ALERT_WEBHOOK_URL` posts.

## Design

```mermaid
flowchart TD
  Web["difflab-web (Service JWT)"] -->|"ConnectRPC h2c / HTTP1.1"| API["difflab-sandbox-api"]
  Runner["difflab sandbox up (Runner JWT)"] -->|"Outbound ConnectRPC"| API
  API --> PG["Postgres Isolated Tables\n(execution_runners, execution_sandboxes, execution_jobs)"]
  API --> Wake["PostgresWakeBus (LISTEN/NOTIFY)"]
  API --> Driver["libs/sandbox (agent-sandbox | k8s-job | docker)"]
  API -->|"standardwebhooks + x-request-id"| WebCB["difflab-web /api/integrations/sandbox/callback"]
```

- `src/server.ts` multiplexes `h2c` (HTTP/2 cleartext) and HTTP/1.1 on a single port, runs `/healthz` and `/readyz`, schedules the background lease-expiry and auto-spill sweeper, and drains connections, callbacks, `WakeBus`, and the PostgreSQL pool on `SIGTERM`/`SIGINT`.
- `src/routes.ts` authenticates short-lived HS256 service JWTs (`SANDBOX_SERVICE_JWT_SECRET`) and scoped runner JWTs, propagates `x-request-id`, and wraps every unary RPC in `runWithWideEvent`.
- `src/service.ts` coordinates job deduplication, local-first routing with grace-window remote spill, `FOR UPDATE SKIP LOCKED` claims, `WatchAssignments` streaming, `lease_token` fencing, and `CancelJob` sandbox release.
- `src/callbacks.ts` signs state/phase/completion payloads via `standardwebhooks` (`MIT`), retries `5xx` responses with backoff, records callback audit columns on `execution_jobs`, and emits `sandbox.callback_failed` + optional alert webhook notifications on exhaustion.

## References

- ADR 0009: [../../../adr/0009-sandbox-connectrpc-service-and-persistence-split/ADR.md](../../../adr/0009-sandbox-connectrpc-service-and-persistence-split/ADR.md)
- Protobuf contract: [../../../proto/sandbox/v1/README.md](../../../proto/sandbox/v1/README.md)
- Deployment contract: [../deployment.md](../deployment.md)
