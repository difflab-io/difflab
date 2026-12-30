# `apps/difflab-sandbox-api`

Isolated TypeScript/Bun ConnectRPC service owning sandbox provisioning (`docker`, `k8s-job`, `agent-sandbox`), PostgreSQL job queueing (`FOR UPDATE SKIP LOCKED`), outbound runner assignment streams, split-brain lease fencing, and signed `standardwebhooks` callbacks back to `apps/difflab-web`.

## Endpoints and Transport

- Dual `h2c` (HTTP/2 cleartext prior knowledge) and HTTP/1.1 ConnectRPC on `HOST:PORT` (default `0.0.0.0:8080`).
- `GET /healthz`: process liveness probe (no database call, no auth).
- `GET /readyz`: database schema readiness probe (`503` during `SIGTERM` drain or schema failure).
- `sandbox.v1.ExecutionService`, `sandbox.v1.SandboxService`, `sandbox.v1.RunnerService`.

## Running Locally

```bash
DATABASE_URL=postgres://difflab:difflab-dev-password@127.0.0.1:5432/difflab \
SANDBOX_RUNTIME=docker \
SANDBOX_SERVICE_JWT_SECRET=difflab-dev-sandbox-service-jwt-secret \
SANDBOX_CALLBACK_SIGNING_SECRET=difflab-dev-sandbox-callback-secret \
mise run //apps/difflab-sandbox-api:run
```

## Architecture

See [docs/architecture/difflab-sandbox-api/index.md](../../docs/architecture/difflab-sandbox-api/index.md).
