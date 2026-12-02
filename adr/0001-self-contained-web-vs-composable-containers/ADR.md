# Self-contained difflab-web with injected execution adapters vs. composable containers

- **Status:** proposed
- **Deciders:** Difflab core team
- **Date:** 2026-12-02

## Context and Problem Statement

Difflab currently splits runtime responsibilities across `apps/difflab-web` (SvelteKit UI and generic auth), `apps/difflab-cli` (CLI, stdio MCP, and local `difflab ui`), `apps/difflab-api` (Connect/Protobuf API scheduled for retirement in `DIFF-322`), `libs/difflab-db` (SQLite and PostgreSQL), and `libs/difflab-client-ts`. Upcoming capabilities include inbound webhooks (Linear, GitHub, GitLab, Atlassian), remote and local agent flow execution, and workspace artifact sync. We must decide whether the open-source `difflab-io/difflab` codebase should center on one self-contained `apps/difflab-web` application with injected execution adapters, or on a composable multi-container stack (Docker Compose with separate web, worker, and database services) used locally and for self-hosting. Without a clear boundary, we risk maintaining duplicate runtimes, confusing the CLI-to-server relationship, and leaking hosted SaaS orchestration into the public repository.

## Decision Drivers

- Keep local single-developer onboarding fast and containerless so the CLI and local UI work without Docker or a cloud account.
- Preserve an offline-capable CLI and MCP subset (`setup`, `templates`, `scaffold`, `log_append`, `.difflab/` files) that works when no server is running.
- Support inbound webhooks (Linear, GitHub, GitLab, Atlassian) and agent flow execution without adding extra always-on services to the open-source repository.
- Maintain a clear freeware vs. payware boundary between this open-source repository and the private hosted SaaS deployment (Vercel + Neon + hosted job execution).
- Keep one HTTP contract (`/api/*` JSON + Zod + header versioning) across local and remote deployments after `DIFF-322`.

## Considered Options

### Option 1: Self-contained `apps/difflab-web` with injected execution adapters

```mermaid
flowchart TD
  CLI1["apps/difflab-cli (CLI + stdio MCP)"] -->|"offline files / local.sqlite or /api/*"| Web1["apps/difflab-web (UI + /api/* + /api/webhooks/*)"]
  Web1 --> Adapter["Injected ExecutionAdapter Seam"]
  Adapter -->|"local mode (loopback, no auth, local.sqlite)"| LocalAgent["Local Coding Agents & Processes"]
  Adapter -->|"cloud mode (Vercel + Neon + OIDC/Bearer)"| CloudJobs["Remote Containerized Job Runner"]
```

One SvelteKit application (`apps/difflab-web`) owns the browser UI, `/api/*` JSON routes, and `/api/webhooks/*` receivers. Runtime behavior switches by configuration and injected adapters: local mode runs directly from `difflab-cli` on `127.0.0.1` with auth disabled, `$DIFFLAB_HOME/local.sqlite`, and a local execution adapter that delegates work to local agents; cloud mode runs on Vercel + Neon PostgreSQL with OIDC/Bearer auth and a remote execution adapter wired by the private hosted SaaS deployment to dispatch containerized jobs.

#### Pros

- Zero Docker requirement for local developers; `difflab` CLI and local `difflab-web` run as self-contained local processes with millisecond offline CLI/MCP workflows.
- One application codebase and one `/api/*` HTTP contract serve both local runs and Vercel SaaS deployments.
- Clean freeware vs. payware separation: `difflab-io/difflab` stays focused on the open-source CLI, local web app, and adapter interfaces, while requiring manual self-hosted setup preserves a clear commercial incentive for teams to adopt the turnkey hosted SaaS (multi-tenant Vercel/Neon infrastructure and managed containerized job execution). A Docker Compose distribution can still be added or expanded downstream later if it benefits adoption.
- Inbound webhooks live inside `apps/difflab-web` (`/api/webhooks/*`), avoiding a separate webhook ingestion service.

#### Cons

- Retains dual-dialect persistence in `libs/difflab-db` (`bun:sqlite` for local mode, PostgreSQL for cloud mode) and requires hardening local SQLite cold-start and upgrade migration locks.
- Vercel serverless functions have short request timeouts, so cloud webhook handlers must hand long-running flows off to an external queue or remote job runner rather than executing inline.
- Packaging `difflab-web` for zero-drift local CLI execution requires either embedding `apps/difflab-web/build` in `@difflab/difflab-cli` or publishing version-locked `@difflab/difflab-web`.

### Option 2: Composable multi-container stack (Docker Compose for local and self-hosted)

```mermaid
flowchart TD
  CLI2["apps/difflab-cli (CLI + stdio MCP)"] -->|"HTTP JSON /api/*"| Web2["web container (UI + /api/* + webhooks)"]
  subgraph Compose["docker-compose.yml (local & self-hosted)"]
    Web2 --> PG2["postgres container (DB + job queue)"]
    Worker2["worker container (consumes queue)"] --> PG2
    Worker2 --> JobContainers["Spawned Job Containers"]
  end
```

Run Difflab as a set of composable containers (`postgres`, `migrate`, `web`, and `worker` for webhook queues and job dispatch) both on developer machines and in self-hosted environments. Drop local SQLite from the server so PostgreSQL is the sole database and CLI always calls `/api/*` over HTTP for workspace state.

#### Pros

- Eliminates dual-dialect SQLite vs. PostgreSQL maintenance, lazy `bun:sqlite` loading, and local SQLite migration races.
- Provides a natural home for Postgres-backed queues (`pg-boss`) and long-running background workers in one local and self-hosted topology.
- Collapses workspace-backed CLI calls to a single HTTP code path (`http://localhost:3000/api/*` or `https://app.difflab.io/api/*`).

#### Cons

- Forces Docker Desktop or OrbStack as a prerequisite for local UI and local project workflows, adding RAM, startup latency, and onboarding friction.
- Expands the open-source operational surface with multi-container orchestration, worker lifecycles, and queue management.
- Weakens the commercial boundary with the hosted SaaS offering by shipping turnkey production-grade containerized job orchestration in the public repository.

## Decision Outcome

Chosen option: Option 1 (Self-contained `apps/difflab-web` with injected execution adapters), because it keeps local developer workflows containerless and offline-capable, unifies UI, `/api/*`, and `/api/webhooks/*` in one application, and establishes a clean open-source vs. hosted SaaS boundary via injected execution adapters.

### Positive Consequences

- `DIFF-322` can proceed directly by consolidating `/api/*` JSON routes into `apps/difflab-web` and retiring `apps/difflab-api` and Connect/Protobuf.
- Local developers run Difflab without Docker while hosted deployments run on Vercel + Neon without managing self-hosted container clusters.
- Paid remote capabilities (managed containerized job dispatch, hosted multi-tenant orchestration, and cloud billing/ops) stay isolated inside the private hosted SaaS codebase behind clean TypeScript adapter interfaces.

### Negative Consequences

- `libs/difflab-db` must maintain SQLite and PostgreSQL compatibility and add a local migration lock so concurrent cold starts and CLI upgrades do not fail `assertSchemaReady`.
- Follow-up work is needed to decide between embedding `apps/difflab-web/build` inside `@difflab/difflab-cli` or publishing `@difflab/difflab-web` as a direct dependency to avoid version-lock drift.
- Existing self-hosted Docker artifacts (`Dockerfile`, `docker-compose.yml`, `.github/workflows/publish-image.yml`) should be kept minimal (single web image only, no multi-container job orchestration) or retired in a follow-up if Vercel-only hosting is chosen.
- Unknowns to resolve in follow-up design work: exact remote job runner provider for Vercel cloud mode (e.g., Fly Machines, Modal, or GitHub Actions) and whether offline edits sync to remote `/api/*` later or remain direct-online when `DIFFLAB_API_URL` is set.

## References

- System architecture overview: [../../docs/architecture/index.md](../../docs/architecture/index.md)
- CLI architecture and local vs. remote boundary: [../../docs/architecture/difflab-cli/index.md](../../docs/architecture/difflab-cli/index.md)
- Deployment architecture: [../../docs/architecture/deployment.md](../../docs/architecture/deployment.md)
- Dual-dialect database architecture: [../../docs/architecture/difflab-db/index.md](../../docs/architecture/difflab-db/index.md)
- API migration plan (`DIFF-322`): `.difflab/plans/261125-difflab-web-api-migration/PLAN.md`
