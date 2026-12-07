# Inbound webhooks for Linear, Jira, GitHub, and GitLab events

- **Status:** proposed
- **Deciders:** Difflab maintainers
- **Date:** 2026-12-07

## Context and Problem Statement

Difflab needs inbound webhooks from **Linear**, **Jira** (Cloud and Data Center), **GitHub**, and **GitLab** to trigger remote flows in sandboxes ([ADR 0004](../0004-workstations-sandboxes-and-remote-flows/ADR.md)). Per [ADR 0001](../0001-self-contained-web-vs-composable-containers/ADR.md), `/api/webhooks/*` lives inside `apps/difflab-web` (Vercel serverless in hosted mode).

These four providers differ in auth (HMAC-SHA256, static tokens, Atlassian JWTs), delivery-ID headers, and app vs. per-org routing. We need one safe, idempotent ingestion and user-onboarding design with zero always-on queue daemons in the OSS repo.

## Decision Drivers

- Acknowledge HTTP `2xx` within provider limits (e.g., GitHub 10s) and Vercel serverless timeouts.
- Verify every delivery before trusting payload fields, supporting provider-specific auth schemes.
- Deduplicate retries even when providers omit a unique delivery-ID header (older GitLab, manual Jira).
- Support both 1-click multi-tenant App installs (hosted SaaS) and zero-app manual webhook URLs (self-hosted, GitLab, Jira).
- Hand off flow launches asynchronously to ADR 0004 sandboxes without adding a standalone broker to OSS.

## Considered Options

### Option A: `WebhookAdapter` + dual app/per-integration routes in `difflab-web` + Postgres delivery log + async dispatch

#### Pros

- Isolates provider differences (GitLab static token, Linear replay window, Jira HMAC/JWT, GitHub HMAC) inside thin adapters.
- Per-integration URLs (`/api/webhooks/:provider/:id`) bind secrets to one tenant before reading payload fields.
- Deduplicates retries via PostgreSQL unique `(provider, integration_id, delivery_key)` with zero extra OSS services.

#### Cons

- Hosted serverless needs a durable async handoff (managed queue or DB sweeper) after returning `202 Accepted`.
- Requires maintaining four small adapters and secret encryption (`DIFFLAB_ENCRYPTION_KEY`).

### Option B: Synchronous inline execution inside `/api/webhooks/*`

#### Pros

- No delivery log or async handoff layer.

#### Cons

- Exceeds GitHub (10s) and Vercel timeouts during VM cold starts, causing retry storms and duplicate runs.

### Option C: Standalone webhook worker + message broker in OSS repo

#### Pros

- Native long-lived worker retries and dead-letter queues.

#### Cons

- Violates [ADR 0001](../0001-self-contained-web-vs-composable-containers/ADR.md) by adding always-on multi-service orchestration to OSS and self-hosted setups.

## Decision Outcome

Chosen option: **Option A**.

### 1. User connection setup (`/<org>/settings/integrations`)

```mermaid
flowchart TD
  Admin["Org Admin opens /org/settings/integrations"] --> Mode{"Connection mode?"}
  Mode -->|"1-click App / OAuth (Hosted GitHub & Linear)"| OAuth["Install App / OAuth callback -> bind installation_id or organizationId"]
  Mode -->|"Manual Webhook (Self-hosted, GitLab, Jira)"| Gen["difflab-web generates /api/webhooks/provider/integrationId + show-once secret"]
  Gen --> Enc["Store secret encrypted (DIFFLAB_ENCRYPTION_KEY); admin pastes into provider"]
  Enc --> Ping["First valid test delivery -> mark integration Verified"]
  OAuth --> Rules["Admin adds webhook_trigger_rules (event + filter -> workspace + flow_name)"]
  Ping --> Rules
```

### 2. Provider verification and routing matrix

| Provider | Route Mode | Verification | Delivery Key (Idempotency) | Tenant Routing |
| --- | --- | --- | --- | --- |
| **GitHub** | `/api/webhooks/github` or `.../github/:id` | `X-Hub-Signature-256` (HMAC-SHA256 raw body) | `X-GitHub-Delivery` | `installation.id` or `integration_id` + `repository.full_name` |
| **Linear** | `/api/webhooks/linear` or `.../linear/:id` | `Linear-Signature` (HMAC-SHA256) + `webhookTimestamp` (~60s window) | `Linear-Delivery` | `organizationId` + `data.teamId` (or `integration_id`) |
| **GitLab** | `/api/webhooks/gitlab/:id` (per-integration) | Timing-safe `X-Gitlab-Token` (HTTPS required; no body HMAC) | `X-Gitlab-Event-UUID` (fallback: body SHA-256) | `integration_id` + `project.id` / `path_with_namespace` |
| **Jira** (Cloud & DC) | `/api/webhooks/jira/:id` (per-integration) | `X-Hub-Signature` (HMAC-SHA256) or Atlassian JWT | `X-Atlassian-Webhook-Identifier` or hash of `(integration_id, event, issue.id, timestamp)` | `integration_id` + `cloudId`/host + `project.key` |

### 3. Webhook ingestion and async sandbox dispatch

```mermaid
flowchart TD
  Ext["Linear / Jira / GitHub / GitLab"] --> Route["POST /api/webhooks/{provider} or /{provider}/{integrationId}"]
  Route --> Adapter["1. Load WebhookAdapter + app or encrypted integration secret"]
  Adapter --> Verify{"2. Adapter.verify() on raw body / headers?"}
  Verify -->|"No"| Reject["Return 401 Unauthorized"]
  Verify -->|"Yes"| Dedupe{"3. Insert (provider, integration_id, delivery_key) in webhook_deliveries"}
  Dedupe -->|"Duplicate"| AckDup["Return 200 OK (already processed)"]
  Dedupe -->|"Inserted"| Ack["4. Return 202 Accepted"]
  Ack --> Match{"5. Matches webhook_trigger_rules?"}
  Match -->|"No"| Ignored["Mark delivery ignored"]
  Match -->|"Yes"| Dispatch["6. Async ExecutionAdapter -> POST /api/sandboxes/acquire (ADR 0004)"]
  Dispatch --> Run["7. Launch remote flow in sandbox mux + link sandbox_session_id"]
```

### 4. Data model

```mermaid
erDiagram
  organizations ||--o{ webhook_integrations : owns_rls
  workspaces ||--o{ webhook_integrations : scopes_optional
  webhook_integrations ||--o{ webhook_trigger_rules : defines
  webhook_integrations ||--o{ webhook_deliveries : logs

  webhook_integrations {
    uuid id PK
    uuid organization_id FK
    uuid workspace_id FK "nullable; org-wide or workspace-scoped"
    text provider "github, linear, gitlab, or jira"
    text mode "app_oauth or manual_webhook"
    text external_account_id "installation_id, org_id, cloud_id, or project_id"
    text secret_ciphertext "encrypted with DIFFLAB_ENCRYPTION_KEY; null for shared app"
    timestamp verified_at "set on first valid delivery"
    text status "pending, active, or disabled"
  }
  webhook_trigger_rules {
    uuid id PK
    uuid integration_id FK
    uuid organization_id FK
    uuid workspace_id FK
    text event_type "normalized event name"
    jsonb filter_json "label, mention, branch, or state filters"
    text flow_name
    boolean enabled
  }
  webhook_deliveries {
    uuid id PK
    uuid organization_id FK
    uuid integration_id FK
    text provider
    text delivery_key "unique with (provider, integration_id)"
    text event_type
    text status "received, dispatched, ignored, or failed"
    uuid sandbox_session_id "nullable; ADR 0004 run link"
    timestamp received_at
  }
```

### Security and tenancy rules

- **Verify before parsing:** Constant-time comparison on raw bytes; per-integration routes load the tenant secret from `:integrationId` before reading any payload field.
- **Artifact sync identity:** Automated runs execute under a mapped user or org bot actor so `difflab sync` stays scoped to one `users/<actorUuid>/` subtree ([ADR 0003](../0003-namespaces-object-storage-and-sync/ADR.md)).
- **Secret isolation:** `secret_ciphertext` is never returned by read APIs.

### Positive Consequences

- All four providers share one delivery log, trigger-rule engine, and async ADR 0004 sandbox handoff.
- GitLab static tokens and Jira Cloud/DC quirks stay isolated inside thin provider adapters.

### Negative Consequences

- Adds `webhook_integrations`, `webhook_trigger_rules`, and `webhook_deliveries` migrations in `libs/difflab-db`.
- Requires a concrete hosted durable handoff (e.g., QStash, Cloud Tasks, or DB sweeper) after `202 Accepted`.

### Open Unknowns

- Exact trigger-rule filter schema (`filter_json`) for labels, `@difflab` mentions, PR/MR events, and state transitions.
- Actor attribution when an external Linear/Jira/GitHub/GitLab author has no linked Difflab user.
- Whether Jira Cloud Forge/Marketplace distribution is needed later alongside standard webhooks.
- Retention and payload-redaction policy for `webhook_deliveries`.

## References

- [ADR 0001: Self-contained `difflab-web` with injected execution adapters](../0001-self-contained-web-vs-composable-containers/ADR.md)
- [ADR 0003: Unified personal and org namespaces, UUID-scoped object storage, and per-user two-way sync](../0003-namespaces-object-storage-and-sync/ADR.md)
- [ADR 0004: Cloud-agnostic `mise.toml` workstations, declarative `SandboxProvider` backends, and user-selectable mux sessions](../0004-workstations-sandboxes-and-remote-flows/ADR.md)
