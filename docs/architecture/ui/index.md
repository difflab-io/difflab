# Difflab UI: software architecture

## Overview

`libs/ui` (`@difflab/ui`) is Difflab's shared Svelte 5 component library built on `@cloudvoyant/helical-svelte` and `@cloudvoyant/helical-ui`. It provides the read-only application shell, split inbox layout, artifact renderer, right-hand widget dock, workspace appearance controls, and forge-aware repository helpers consumed by `apps/difflab-web`. State management, data fetching, and authentication remain in `apps/difflab-web`; `libs/ui` stays pure and prop-driven.

## Requirement

### Functional

- Render a consistent icon-only left navigation rail and compact top breadcrumb bar across home, plans, reviews, flows, and `/user/profile` routes.
- Present Plans, Reviews, and Flows in a full-height three-pane editor layout (collapsible Outlook-style inbox list, tabbed document canvas, and collapsible right widget dock) with independent scrolling per pane.
- Render Markdown artifacts safely through Helical UI `Prose`, `Mermaid`, and `CodeBlock` components without raw HTML injection or client-side Markdown parsing.
- Provide LGTM-compatible workspace icon and color customization controls and forge-agnostic repository icons.

### Non-Functional

- Preserve full-viewport height locking with zero double scrollbars on desktop viewports (mobile responsiveness is tracked separately in `DIFF-339`).
- Keep `src/index.ts` limited to re-exports and isolate each component family into its own directory with colocated `types.ts` and `styles.ts`.

## Design

### Components and Responsibilities

```mermaid
flowchart LR
  Web["apps/difflab-web routes"] --> Shell["AppShell<br/>(src/app-shell/)"]
  Web --> Auth["AuthCard<br/>(src/auth-card/)"]
  Web --> Art["ArtifactView<br/>(src/artifacts/)"]
  Web --> WAD["WorkspaceAppearanceDialog & WorkspaceIcon<br/>(src/workspace-appearance/)"]
  Web --> Forge["ForgeIcon & parseRepoRemote<br/>(src/repo-forge/)"]
  Shell --> WAD
  Shell --> Forge
  Art --> Inbox["Inbox<br/>(src/inbox/)"]
  Art --> Widgets["WidgetSidebar, FileExplorerWidget, LogsWidget<br/>(src/widgets/)"]
  Art --> Helical["@cloudvoyant/helical-svelte<br/>(Prose, Mermaid, CodeBlock)"]
```

- `src/app-shell/` (`AppShell.svelte`) owns the collapsed-only left icon rail (`Difflab`, `Plans`, `Reviews`, `Flows`, `Profile`), the compact `h-9` top breadcrumb bar (`owner > workspace > repo`), workspace selector dropdown, and theme `LightSwitch`.
- `src/inbox/` (`Inbox.svelte`) owns the full-height split layout with a collapsible/resizable full-bleed Outlook-style list pane (`All`/`Active` filter pills and icon-only `Sort` menu) and a content column with a far-left list toggle, sharp LGTM-style file tabs, and a far-right widget toggle.
- `src/widgets/` (`WidgetSidebar.svelte`, `FileExplorerWidget.svelte`, `LogsWidget.svelte`, `LogEntryRow.svelte`) implements the collapsible/resizable right widget dock modeled on LGTM's dock pattern, switching between app-specific widgets (`Files` + `Logs` for Plans, `Files` for Reviews, `Logs` + `Files` for Flows). `LogsWidget.svelte` is purely presentation-driven: callers pass pre-mapped `LogWidgetEntry[]` rows and a `LogWidgetFormat` badge, and it renders structured UTC entries with timestamp, level, phase, and event badges alongside plain-text fallback rows.
- `src/artifacts/` (`ArtifactView.svelte`) wires artifact files into `Inbox` tabs and `WidgetSidebar`, rendering Markdown blocks through `@cloudvoyant/helical-svelte` `Prose`, `Mermaid` (`@cloudvoyant/helical-svelte/mermaid`), and `CodeBlock` (`@cloudvoyant/helical-svelte/code-block`).
- `src/workspace-appearance/` (`WorkspaceIcon.svelte`, `WorkspaceAppearanceDialog.svelte`, `constants.ts`) provides the 16-icon and 9-color palette matching LGTM project customization.
- `src/repo-forge/` (`ForgeIcon.svelte`, `parse.ts`) parses SSH and HTTPS remote URLs from any Git forge (GitHub, GitLab, Bitbucket, Codeberg/Forgejo, or generic Git) into a forge icon, display name, and browsable web URL.
- `src/auth-card/` (`AuthCard.svelte`) renders authentication identity and sign-in/sign-out controls on `/user/profile` and standalone auth screens.
- `src/landing/` (`LandingPage.svelte`) renders the public Alpha landing page at `/` using Helical UI `Page variant="landing"`, `PageSection`, and `PageFooter`.

## Sandboxes API and Org Workstation UI (ADR 0009)

`apps/difflab-web` serves the sandbox control-plane API (`/api/sandboxes/*`), live SSE event streams (`/api/sandboxes/events`, `/api/flows/events`), and the organization Sandboxes page (`/<org>/sandboxes`).

- **Control-plane service (`src/lib/server/sandboxes/runner-service.ts`):** `SandboxRunnerService` verifies org membership and workspace access, validates and persists org `mise.toml` / `sandbox_policies` in PostgreSQL, and delegates all flow dispatch, job cancel/retry, runner listing/revocation, ConnectRPC runner token minting, and sandbox release strictly to `apps/difflab-sandbox-api` over ConnectRPC (zero SSH User CA or legacy `SandboxProvider`).
- **Routes and DTO boundaries (`src/lib/server/api/routes/sandboxes.ts`, `dtos/sandboxes.ts`):** Exposes `GET /overview`, `PUT /policy/:orgSlug`, `POST /dispatch`, `GET /dispatch/:jobId`, `POST /dispatch/:jobId/{cancel,retry}`, `GET /runners`, `DELETE /runners/:runnerId`, `POST /runners/token`, `POST /:id/release`, and `GET/PUT /workstations/:orgSlug`.
- **Sandboxes UI (`src/routes/[owner]/sandboxes/`):** Displays connected local developer machines (`environment: local`, `runtimeKind: host | docker`), active zero-SSH remote sandboxes (`environment: remote`, `runtimeKind: docker | k8s-job | agent-sandbox`), live SSE-driven flow status, and the organization `mise.toml` / runner policy editor.
