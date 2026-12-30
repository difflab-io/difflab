# Sandboxes

## Overview

The Sandboxes feature provides the organization-scoped `/[owner]/sandboxes` route with two tabs (`Active` and `Sandbox Config`) for inspecting connected developer machines, remote sandboxes, unassigned jobs, and organization `mise.toml` runner policies.

## Design

### Layout

```text
+-------------------------------------------------------------------+
| Topbar: Active | Sandbox Config segmented tabs                    |
+-------------------------------------------------------------------+
| Active tab:                                                       |
|  - ConnectedWorkstationsCard (local runners + active flows)       |
|  - ActiveSandboxesCard (remote sandboxes + unassigned jobs)       |
| Sandbox Config tab:                                               |
|  - WorkstationConfigCard (mise.toml tools + routing policies)     |
+-------------------------------------------------------------------+
```

### Behavior

- **Default:** Opens the `Active` tab with live runner cards showing orthogonal `environment` (`local | remote`) and `runtime_kind` (`host | docker | k8s-job | agent-sandbox`) badges, nested active flows, remote sandboxes, and queued or interrupted jobs.
- **Interaction:** Users can refresh overview state, receive live status/phase updates over `GET /api/sandboxes/events` SSE (`SandboxesPresenter.connectEvents()`), dismiss idle offline runners, retry unassigned jobs (local or remote), and edit/save organization sandbox policies under `?tab=config`.
- **Loading, empty, and error:** Validates `mise.toml` `[tools]` syntax client-side before saving and surfaces inline errors on API failures.

## Implementation

### Public API

Exported from `src/lib/components/sandboxes/index.ts`:

| Export | Kind | Purpose |
| :-- | :-- | :-- |
| `ConnectedWorkstationsCard` | Component | Renders developer machines, online status, dismiss action, and running flows |
| `ActiveSandboxesCard` | Component | Renders remote sandboxes and unassigned/interrupted dispatch jobs with retry actions |
| `WorkstationConfigCard` | Component | Renders the `mise.toml` `[tools]` editor and organization sandbox routing policies |
| `SandboxesTopbarControls` | Component | Segmented topbar switcher between `Active` and `Sandbox Config` |
| `SandboxesPresenter` | Class | Reactive Svelte 5 presenter owning overview refresh, runner dismiss, job retry, and policy save |
| `activeMachineViewModel` | View Model | Projects `ApiActiveMachine` into `ActiveMachineViewModel` |
| `unassignedJobViewModel` | View Model | Projects `ApiFlowDispatchJob` into `UnassignedJobViewModel` |
| `sandboxPolicyViewModel` | View Model | Projects and validates `ApiSandboxPolicy` form state and update payloads |
| `sandboxesStyles` | Styles | Component-scoped class tokens for Sandboxes views |

### State and Data Flow

`src/routes/[owner=owner]/sandboxes/+page.server.ts` loads `ApiSandboxesOverview` via `SandboxRunnerService` and hydrates `SandboxesPresenter` on the client. All view transformations run through `defineViewModel` projections under `src/lib/components/sandboxes/view-models/`.
