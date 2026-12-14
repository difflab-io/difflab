# Difflab Web: software architecture

## Overview

`apps/difflab-web` is Difflab's single SvelteKit 5 web application and versioned JSON HTTP API (`/api/*`). It serves developers in local mode (`difflab server up` over SQLite) and teams in hosted or self-hosted deployments (over PostgreSQL). Generic UI primitives live in `libs/ui` (`@difflab/ui`) and `@cloudvoyant/helical-svelte`; `apps/difflab-web` owns routes, server loaders, domain presenters, view models, and feature compositions.

## Requirement

### Functional

- Render organization- and workspace-scoped views for Plans, Reviews, Flows, Metrics, Sandboxes, Workspace Settings, and Profile across local and cloud modes.
- Keep route pages thin by delegating data loading to domain server modules (`src/lib/server/`) and client state/transformations to feature presenters and view-model modules (`src/lib/<feature>/`).
- Expose a versioned OpenAPI-documented `/api/*` JSON surface shared with `apps/difflab-cli` via `libs/difflab-client-ts`.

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
  Features --> Presenters["Presenters & View Models<br/>(src/lib/<feature>/)"]
  Features --> UI["@difflab/ui + @cloudvoyant/helical-svelte"]
  Features --> Charts["@tanstack/charts/svelte"]
  Loaders --> DB["libs/difflab-db"]
```

- `src/routes/` defines SSR pages and `/api/*` HTTP endpoints.
- `src/lib/server/` owns domain server loaders (`workspace/`, `artifacts/`, `auth/`, `metrics/`) and API services (`api/services/`).
- `src/lib/<feature>/` owns client-side reactive presenters (`presenter.svelte.ts`) and pure view-model builders (`view-models.ts`).
- `src/lib/components/<feature>/` owns presentation-focused Svelte 5 feature components.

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
| Metrics | `/[owner]/metrics`, `/[owner]/[workspace]/metrics` | [features/metrics.md](./features/metrics.md) |
| Workspace Settings | Triggered from workspace views and `AppShell` | [features/workspace-settings.md](./features/workspace-settings.md) |
| Landing | `/` | [features/landing.md](./features/landing.md) |

## Implementation

### Feature Organization

Every feature owns a component folder under `src/lib/components/<feature>/` with an `index.ts` barrel re-exporting its public surface, optional colocated `styles.ts` and `types.ts`, and a matching domain module under `src/lib/<feature>/` when it requires presenters or view-model transformations.

### Public API Documentation Rule

Each web feature maintains a `ui-component-architecture` document under `apps/difflab-web/docs/features/<feature>.md` covering public components, exported view models, and presenter public APIs only.

## References

- System architecture overview: [../../../docs/architecture/index.md](../../../docs/architecture/index.md)
- Shared UI component library: [../../../docs/architecture/ui/index.md](../../../docs/architecture/ui/index.md)
- Flow metrics system architecture: [../../../docs/architecture/metrics.md](../../../docs/architecture/metrics.md)
