# Difflab Web: software architecture

## Overview

`apps/difflab-web` is Difflab's single SvelteKit 5 web application and versioned JSON HTTP API (`/api/*`). It serves developers in local mode (`difflab server up` over SQLite) and teams in hosted or self-hosted deployments (over PostgreSQL). Generic UI primitives live in `libs/ui` (`@difflab/ui`) and `@cloudvoyant/helical-svelte`; `apps/difflab-web` owns routes, server loaders, domain presenters, view models, and feature compositions.

## Requirement

### Functional

- Render organization- and workspace-scoped views for Plans, Reviews, Flows, Metrics, Webhooks, Sandboxes, Workspace Settings, and Profile across local and cloud modes.
- Keep route pages thin by delegating data loading to domain server modules (`src/lib/server/`) and client state/transformations to colocated feature presenters and view-model modules (`src/lib/components/<feature>/`).
- Expose a versioned OpenAPI-documented `/api/*` JSON surface shared with `apps/difflab-cli` via `libs/difflab-client-ts`, plus unauthenticated Kubernetes liveness (`/api/healthz`) and readiness (`/api/readyz`) probes.

### Non-Functional

- Preserve full-viewport height locking with independent pane scrolling and zero theme flicker across dark and light modes.
- Keep browser bundles free of `node:*` built-in imports by consuming browser-safe entry points (`utils/client`, `difflab-db/schema/*`).

## Design

### Components and Responsibilities

```mermaid
flowchart LR
  Routes["SvelteKit Routes<br/>(src/routes/)"] --> Loaders["Server Loaders & API Services<br/>(src/lib/server/)"]
  Routes --> Shell["AppShell<br/>(components/app-shell/)"]
  Routes --> Features["Feature Views<br/>(components/<feature>/)"]
  Features --> Presenters["Presenters & View Models<br/>(components/<feature>/view-models/)"]
  Features --> UI["@difflab/ui + @cloudvoyant/helical-svelte"]
  Features --> Charts["@tanstack/charts/svelte"]
  Loaders --> DB["libs/difflab-db"]
  Loaders --> Storage["libs/difflab-storage"]
```

- `src/routes/` defines SSR pages and `/api/*` HTTP endpoints.
- `src/lib/server/` owns domain server loaders (`workspace/`, `artifacts/`, `auth/`, `metrics/`) and API services (`api/services/`).
- `src/lib/components/<feature>/` owns presentation-focused Svelte 5 feature components along with colocated reactive presenters (`presenter.svelte.ts`) and `defineViewModel` builders (`view-models/`).

### Data and Control Flow

1. A route `+page.server.ts` authenticates the caller, resolves org/workspace/repo scope through `src/lib/server/`, and returns typed props.
2. The route `+page.svelte` mounts `AppShell` and passes loaded payloads into the feature entry component.
3. Feature components instantiate a domain presenter (when stateful) or render pure view models over `@difflab/ui`, `@cloudvoyant/helical-svelte`, and `@tanstack/charts/svelte`.

### Interfaces and Contracts

#### Feature Catalog (Public API Docs)

| Feature | Routes | Feature Doc |
| :-- | :-- | :-- |
| App Shell | All authenticated and local routes | [features/app-shell.md](./features/app-shell.md) |
| Artifacts (Shared) | Shared across Plans, Reviews, Flows | [features/artifacts.md](./features/artifacts.md) |
| Plans | `/[owner]/plans`, `/[owner]/[workspace]/plans`, `/[owner]/plans/[slug]` | [features/plans.md](./features/plans.md) |
| Reviews | `/[owner]/reviews`, `/[owner]/[workspace]/reviews`, `/[owner]/reviews/[slug]` | [features/reviews.md](./features/reviews.md) |
| Flows | `/[owner]/flows`, `/[owner]/[workspace]/flows`, `/[owner]/flows/[slug]` | [features/flows.md](./features/flows.md) |
| Metrics | `/[owner]/metrics/{analytics,data}`, `/[owner]/[workspace]/metrics/{analytics,data}` | [features/metrics.md](./features/metrics.md) |
| Webhooks | `/[owner]/webhooks` | [features/webhooks.md](./features/webhooks.md) |
| Sandboxes | `/[owner]/sandboxes` | [features/sandboxes.md](./features/sandboxes.md) |
| Workspace Settings | Triggered from workspace views and `AppShell` | [features/workspace-settings.md](./features/workspace-settings.md) |
| Landing | `/` | [features/landing.md](./features/landing.md) |

## Implementation

### Feature Organization

Every feature owns a component folder under `src/lib/components/<feature>/` with an `index.ts` barrel re-exporting its public surface, optional colocated `styles.ts`, `types.ts`, `presenter.svelte.ts`, and `view-models/` (using `defineViewModel` from `utils/view-model`).

### Public API Documentation Rule

Each web feature maintains a `ui-component-architecture` document under `docs/architecture/difflab-web/features/<feature>.md` covering public components, exported view models, and presenter public APIs only.

### Container Runtime and Probes

`src/hooks.server.ts` configures JSONL wide-event logging (`DIFFLAB_LOG=info`, `DIFFLAB_LOG_FORMAT=jsonl`) via `src/lib/server/runtime.ts`, validates cloud configuration and database schema readiness (`ensureWebStartupReady()`) inside `ServerInit` before `@sveltejs/adapter-node` binds a port, composes `loggingHook` (`x-request-id` correlation) and `authHook` from `src/lib/server/hooks/` via `sequence(...)`, and closes the database pool on `sveltekit:shutdown`. `src/server.ts` wraps `@sveltejs/adapter-node`'s `build/index.js` only to attach the legacy WebSocket runner hub. See [deployment architecture](../deployment.md) for the full Kubernetes container and Docker Compose contract.

## References

- System architecture overview: [../index.md](../index.md)
- Shared UI component library: [../ui/index.md](../ui/index.md)
- Flow metrics system architecture: [../metrics.md](../metrics.md)
