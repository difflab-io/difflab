# Webhooks

## Overview

The Webhooks feature provides a top-level organization view at `/[owner]/webhooks` (linked directly above Sandboxes in the left sidebar footer) for managing inbound GitHub and Linear webhook listeners, signing secrets, and recent trigger deliveries.

## Design

### Layout

```text
+-------------------------------------------------------------------+
| Header: Webhooks title + Refresh action                           |
+-------------------------------------------------------------------+
| WebhookListenersCard                                              |
|  - Provider selector + Add listener action                        |
|  - One-time signing secret notice (after creation)                |
|  - Listener rows (provider badge, Verified/Pending, Test ping)    |
|  - Recent delivery rows (event type, status, ref, job/key)        |
+-------------------------------------------------------------------+
```

### Behavior

- **Default:** Loads configured GitHub, Linear, and Standard Webhooks listeners with rule counts and recent deliveries (including `suppressed_reason` badges and `retry_pending` outbox status).
- **Interaction:** Creating a listener surfaces its one-time signing secret and refreshes the list; clicking `Test ping` dispatches a signed verification event; org admins can click `Replay` on failed, ignored, or retry-pending deliveries (`POST /api/webhooks/deliveries/:id/replay`).
- **Loading, empty, and error:** Disables mutation buttons while requests are in flight, renders empty-state guidance when no listeners exist, and displays inline API errors.

## Implementation

### Public API

Exported from `src/lib/components/webhooks/index.ts`:

| Export | Kind | Purpose |
| :-- | :-- | :-- |
| `WebhookListenersCard` | Component | Renders webhook listener creation, one-time secret banner, verification status, and recent deliveries |
| `WebhooksPresenter` | Class | Reactive Svelte 5 presenter owning `refresh`, `createWebhook`, and `sendTestPing` state and API calls |
| `webhookIntegrationViewModel` | View Model | Pure `defineViewModel` projection mapping `ApiWebhookIntegrationBundle` to `WebhookIntegrationViewModel` |
| `webhooksStyles` | Styles | Component-scoped class tokens for Webhooks page layout and badges |

### State and Data Flow

`src/routes/[owner=owner]/webhooks/+page.server.ts` loads `ApiWebhookIntegrationBundle[]` through `WebhookService` and hydrates `WebhooksPresenter` on the client. `WebhooksPresenter` projects rows through `webhookIntegrationViewModel` and refreshes via `/api/webhooks/integrations`.
