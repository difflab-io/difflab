---
title: 'Kubernetes-forward inbound webhooks, Postgres outbox dispatch, loop prevention, and edge routing'
status: proposed
deciders: 'Difflab maintainers'
date: '2026-12-28'
---

# Kubernetes-forward inbound webhooks, Postgres outbox dispatch, loop prevention, and edge routing

## Context and Problem Statement

[ADR 0005](../0005-remote-flows/ADR.md) designed inbound webhooks for Vercel serverless functions and GCE virtual machines. That design assumed slow VM startup, cloud-specific queues (QStash or GCP Cloud Tasks), polling, and SSH terminal attach.

Under [ADR 0009](../0009-sandbox-connectrpc-service-and-persistence-split/ADR.md), `difflab-web` runs as a Postgres-only container on Kubernetes and dispatches flows to `apps/difflab-sandbox-api` over ConnectRPC (`DispatchJob`). Four gaps remain:

1. Cloud queues (Cloud Tasks, SQS, QStash) break multi-cloud and self-hosted portability.
2. Actions by `difflab[bot]` or configured `bot_principals` create new webhooks that can trigger infinite loops.
3. Hosted `preview-*` stacks use Envoy Gateway OIDC login, which blocks unauthenticated webhook senders unless webhook paths are explicitly carved out.
4. `webhook_deliveries` has no payload redaction, automatic retention cleanup, or safe manual retry path.

If Difflab leaves these gaps open, webhooks remain tied to serverless queues, risk runaway bot loops, and drop events during sandbox restarts.

## Decision Drivers

- Keep webhook ingestion cloud-agnostic with zero external message brokers or cloud queues.
- Reply to external webhook senders in under 1 second after making sure that the raw-byte signature is valid.
- Guarantee delivery from `difflab-web` to `difflab-sandbox-api` without launching duplicate sandboxes.
- Stop infinite bot-triggered feedback loops across GitHub, Linear, and Standard Webhooks.
- Use permissive open-source libraries (`MIT` or `Apache-2.0`) instead of custom cryptography or per-sender webhook code.
- Work behind Kubernetes Envoy Gateway preview protection on `prod`, `dev`, and `preview-*`.
- Keep `webhook_deliveries` redacted, bounded in size, and auditable.

## Considered Options

### Axis 1: Handoff From `difflab-web` to `difflab-sandbox-api`

```mermaid
flowchart TD
  A1["Axis 1: Webhook Async Handoff"]
  A1 -->|"Chosen: zero extra infra, cloud-agnostic"| O1A["Fast ConnectRPC DispatchJob + Postgres Outbox Sweeper"]
  A1 -->|"Rejected: vendor lock-in"| O1B["Managed Cloud Queue (Cloud Tasks / SQS / QStash)"]
  A1 -->|"Rejected: heavy Day 1 ops"| O1C["Dedicated Broker (RabbitMQ / Kafka)"]
```

#### Option 1A: Fast ConnectRPC `DispatchJob` and Postgres Outbox Sweeper (Chosen)

After signature verification and saving the `webhook_deliveries` row, `difflab-web` calls `DispatchJob` directly (a fast Postgres insert under 20 ms) and returns `202 Accepted`. If `difflab-sandbox-api` is temporarily unreachable, `difflab-web` marks the row `retry_pending` in Postgres (an outbox, meaning a saved retry queue in the database) and still returns `202 Accepted`. A background sweeper inside `difflab-web` retries pending rows with backoff until they succeed or fail.

##### Pros

- Needs zero external queue infrastructure across Docker Compose, enterprise Kubernetes, and hosted SaaS.
- Survives rolling restarts of `difflab-sandbox-api` without dropping webhooks.
- Retries never create duplicate sandboxes because `DispatchJob` uses `delivery_key` as its `idempotency_key`.

##### Cons

- Needs at least one running `difflab-web` pod to run the retry sweeper (`dev`, `stage`, and `prod` stay at `minScale: 1`).

#### Option 1B: Managed Cloud Queue (Cloud Tasks, SQS, or QStash)

##### Pros

- Offloads retries to a managed cloud queue.

##### Cons

- Locks self-hosted and enterprise deployments to vendor SDKs and credentials.

#### Option 1C: Dedicated Message Broker (RabbitMQ or Kafka)

##### Pros

- Handles high-volume event streaming.

##### Cons

- Adds stateful broker operations for low webhook volume.

### Axis 2: Bot Echo and Infinite-Loop Prevention

#### Option 2A: Bot Identity Suppression, Origin Markers, Active-Run Dedupe, and Cooldown (Chosen)

Before matching `webhook_trigger_rules`, `difflab-web` runs three guards:

1. Bot actor guard: Drop events sent by Difflab's own app or any org `bot_principals` entry unless a rule explicitly opts in.
2. Origin marker guard: Drop comments, commits, or PR bodies that contain Difflab's hidden bot-origin marker (`X-Difflab-Bot-Origin`).
3. Active-run dedupe and cooldown: Skip dispatching when a job for the same workspace, external target, and flow is already active or inside the rule's cooldown window. Record every skipped event in `webhook_deliveries` with `status = 'ignored'` and a `suppressed_reason` (`bot_actor`, `origin_marker`, `active_run`, or `cooldown`).

##### Pros

- Stops runaway LLM spend and infinite comment loops across every provider.
- Shows the exact skip reason in the Webhooks UI.

##### Cons

- Requires keeping org `bot_principals` synced with installed GitHub and Linear apps.

#### Option 2B: Provider Delivery ID Deduplication Only

##### Pros

- Adds zero extra payload inspection.

##### Cons

- Blocks only HTTP retries of the same delivery. A bot posting a new comment creates a fresh delivery ID and loops forever.

### Axis 3: Kubernetes Edge Auth and Preview Webhook Routing

#### Option 3A: Envoy Gateway `PublicPaths` Carve-Out and Stable `dev`/`prod` App Endpoints (Chosen)

Include `/api/webhooks/` and `/api/integrations/sandbox/callback` in `difflab-web`'s Envoy Gateway `EdgeAuth.PublicPaths`. External senders bypass edge OIDC login and rely on raw-byte cryptographic signature verification inside `difflab-web`. Keep shared GitHub and Linear Apps pointed at stable `prod` and `dev` URLs. Test ephemeral `preview-*` stacks with signed synthetic deliveries or per-integration manual URLs (`/api/webhooks/:provider/:id`).

##### Pros

- Requires no webhook fan-out proxy.
- Keeps Envoy preview protection active on all browser and UI routes.

##### Cons

- Preview stacks do not receive live shared-app webhook traffic automatically.

#### Option 3B: Central Webhook Fan-Out Proxy

##### Pros

- Mirrors live `dev` webhooks to temporary PR preview stacks.

##### Cons

- Adds a stateful proxy and risks triggering duplicate runs against shared test repositories.

### Axis 4: Delivery Retention, Redaction, and Replay

#### Option 4A: Redacted Summaries, 30-Day Cleanup, and Admin Replay (Chosen)

Save normalized delivery metadata and a small redacted `payload_summary_json` (action, repo or issue ID, labels, branch, and safe prompt context without tokens or large diffs) in `webhook_deliveries`. Run a daily cleanup job to delete deliveries older than `DIFFLAB_WEBHOOK_RETENTION_DAYS` (default `30`). Provide an org-admin replay endpoint (`POST /api/webhooks/deliveries/:id/replay`) to re-run a failed or ignored delivery with a fresh idempotency key (`<delivery_key>:replay:<timestamp>`).

##### Pros

- Keeps Postgres storage bounded and strips secrets from stored payloads.
- Gives org admins a one-click retry in the Webhooks UI after transient outages or rule fixes.

##### Cons

- Does not retain raw third-party payloads after ingestion.

#### Option 4B: Store Full Unredacted Payloads Forever

##### Pros

- Keeps complete raw provider payloads in Difflab.

##### Cons

- Grows Postgres without bound and risks storing sensitive third-party fields.

## Decision Outcome

Difflab adopts options 1A, 2A, 3A, and 4A. Inbound webhooks run on Postgres, `difflab-web`, and ConnectRPC `difflab-sandbox-api` with zero cloud queues, deterministic loop guards, Envoy `PublicPaths` routing, and redacted delivery logs.

### 1. Layered Webhook Architecture

```mermaid
flowchart TD
  subgraph Providers["1. External Event Sources"]
    GH["GitHub"]
    Lin["Linear"]
    Std["Standard Webhooks Senders"]
  end

  subgraph Edge["2. Edge Ingress"]
    Envoy["Envoy Gateway"]
  end

  subgraph Services["3. Difflab Services"]
    Web["difflab-web"]
    SandboxAPI["difflab-sandbox-api"]
  end

  subgraph Data["4. Persistence"]
    PG["Postgres"]
  end

  GH -->|"HTTPS + @octokit/webhooks-methods"| Envoy
  Lin -->|"HTTPS + @linear/sdk/webhooks"| Envoy
  Std -->|"HTTPS + standardwebhooks"| Envoy
  Envoy -->|"HTTPS (PublicPaths bypass)"| Web

  Web -->|"ConnectRPC DispatchJob (JWT)"| SandboxAPI
  SandboxAPI -->|"HTTPS standardwebhooks callback"| Web
  Web -->|"pg + RLS (deliveries, rules, flow_runs)"| PG
  SandboxAPI -->|"pg + RLS (jobs, runners, sandboxes)"| PG
```

### 2. Ingestion, Loop Guard, and Outbox Retry Flow

```mermaid
sequenceDiagram
  participant Ext as "Webhook Provider"
  participant Web as "difflab-web"
  participant PG as "Postgres"
  participant Svc as "difflab-sandbox-api"

  Ext->>Web: POST /api/webhooks/{provider}[/{id}] (raw body + signature)
  Web->>PG: Load integration + encrypted secret
  Web->>Web: Check raw-byte signature (401 on failure)
  Web->>PG: Save webhook_deliveries row (skip if duplicate)
  alt Duplicate delivery_key
    Web-->>Ext: 200 OK (duplicate)
  else New delivery
    Web->>PG: Check bot_principals, active runs, and cooldown
    alt Suppressed (bot echo, marker, active run, or cooldown)
      Web->>PG: Mark delivery ignored (suppressed_reason)
      Web-->>Ext: 202 Accepted (ignored)
    else Matches enabled trigger rule
      Web->>Svc: ConnectRPC DispatchJob (idempotency_key=delivery_key, dedupe_key=target+flow)
      alt DispatchJob succeeds (<20ms)
        Svc-->>Web: job_id (Queued)
        Web->>PG: Mark delivery dispatched (dispatch_job_id)
        Web-->>Ext: 202 Accepted (dispatched)
      else Transient timeout or 5xx
        Web->>PG: Mark delivery retry_pending (next_retry_at)
        Web-->>Ext: 202 Accepted (queued for retry)
        Note over Web,PG: Background sweeper retries DispatchJob with backoff
      end
    end
  end
```

### 3. Webhook and Outbox Data Model

```mermaid
erDiagram
  WEBHOOK_INTEGRATIONS ||--o{ WEBHOOK_TRIGGER_RULES : defines
  WEBHOOK_INTEGRATIONS ||--o{ WEBHOOK_DELIVERIES : audits
  BOT_PRINCIPALS ||--o{ WEBHOOK_DELIVERIES : suppresses

  WEBHOOK_INTEGRATIONS {
    uuid id PK
    uuid organization_id FK
    uuid workspace_id FK
    text provider "github | linear | standard"
    text mode "app_oauth | manual_webhook"
    text external_account_id
    text secret_ciphertext
    timestamp verified_at
    text status "pending | active | disabled"
  }
  WEBHOOK_TRIGGER_RULES {
    uuid id PK
    uuid integration_id FK
    uuid organization_id FK
    text workspace_key
    text event_type
    jsonb filter_json
    text flow_name
    text execution_target "auto | local | remote"
    int cooldown_seconds
    boolean enabled
  }
  WEBHOOK_DELIVERIES {
    uuid id PK
    uuid organization_id FK
    uuid integration_id FK
    text provider
    text delivery_key "UNIQUE with (provider, integration_id)"
    text event_type
    text external_ref
    text actor_ref
    text status "received | verified_ping | retry_pending | dispatched | ignored | failed"
    text suppressed_reason "nullable: bot_actor | origin_marker | active_run | cooldown"
    jsonb payload_summary_json "redacted metadata for UI and replay"
    int retry_count
    timestamp next_retry_at
    text dispatch_job_id
    text error_message
    timestamp received_at
  }
  BOT_PRINCIPALS {
    uuid id PK
    uuid organization_id FK
    text provider "github | linear | standard"
    text external_id
    text handle
  }
```

### 4. Permissive Libraries and Provider Contract

Difflab uses established `MIT` and `Apache-2.0` libraries instead of hand-written signature code:

- GitHub (`/api/webhooks/github` and `/api/webhooks/github/:id`): Uses `@octokit/webhooks-methods` and `@octokit/webhooks-types` (`MIT`) to make sure that `X-Hub-Signature-256` is valid, deduplicates by `X-GitHub-Delivery`, and skips `sender.type === 'Bot'` or matching `bot_principals`.
- Linear (`/api/webhooks/linear` and `/api/webhooks/linear/:id`): Uses `@linear/sdk/webhooks` (`MIT`) to make sure that `Linear-Signature` and its timestamp window are valid, deduplicates by `Linear-Delivery`, and skips Difflab app actors.
- Generic Standard Webhooks (`/api/webhooks/standard/:id`): Uses `standardwebhooks` (`MIT`, spec `Apache-2.0`) to make sure that `webhook-id`, `webhook-timestamp`, and `webhook-signature` are valid without custom provider code.
- Internal sandbox callbacks (`POST /api/integrations/sandbox/callback`): Uses `standardwebhooks` (`MIT`) with `SANDBOX_CALLBACK_SIGNING_SECRET` to update `flow_runs`, `flow_run_model_usage`, and `metrics_rollups`.
- Deferred adapters: GitLab (`P-DIFF-143`, `@gitbeaker/rest` `MIT`) and Jira (`P-DIFF-144`, `jose` `MIT`) live in separate projects and plug into `defineWebhookAdapter`.
- Admin replay (`POST /api/webhooks/deliveries/:id/replay`): Lets an org admin re-evaluate saved `payload_summary_json` and call `DispatchJob` with a fresh idempotency key (`<delivery_key>:replay:<epochMs>`).

### 5. Security, Edge Routing, and Observability

- Make sure that every signature matches the raw request bytes before parsing JSON. Never return `secret_ciphertext` from read APIs.
- Carve `/api/webhooks/` and `/api/integrations/sandbox/callback` out of Envoy Gateway OIDC via `EdgeAuth.PublicPaths`.
- Run the 15-second outbox retry sweeper (max 5 attempts) and daily 30-day retention cleanup under a Postgres advisory lock (`pg_try_advisory_lock`) so only one `difflab-web` replica runs each tick.
- Emit JSONL wide-event logs (`logx.ts`, `DIFFLAB_LOG=info`, `DIFFLAB_LOG_FORMAT=jsonl`) with `x-request-id` traced from inbound webhook through `DispatchJob` and sandbox callbacks. Emit canonical failure events (`webhook.dispatch_failed`, `webhook.outbox_exhausted`, `sandbox.callback_failed`) for Cloud Logging alerts and optional `DIFFLAB_ALERT_WEBHOOK_URL` posts.
- Keep `difflab-web` free of cloud queue SDKs (`@google-cloud/tasks`, `@aws-sdk/client-sqs`, QStash).

### Positive Consequences

- Removes cloud queue lock-in while surviving temporary `difflab-sandbox-api` restarts.
- Stops bot-echo loops and displays clear skip reasons in the Webhooks UI.
- Bounds delivery table growth through redaction and 30-day cleanup.

### Negative Consequences

- Adds audit and retry columns to `webhook_deliveries` and `cooldown_seconds` to `webhook_trigger_rules`.
- Runs a small background sweeper timer inside `difflab-web` that stops cleanly on `SIGTERM`.

### Open Unknowns

- Default per-rule cooldown window (60 seconds vs. 300 seconds) for rapid PR push bursts.
- Exact normalized fields expected by `/api/webhooks/standard/:id`.

## References

- Superseded decision: [ADR 0005](../0005-remote-flows/ADR.md)
- Companion sandbox and Kubernetes decision: [ADR 0009](../0009-sandbox-connectrpc-service-and-persistence-split/ADR.md)
- Bot attribution model: [ADR 0007](../0007-bot-and-human-attribution-model/ADR.md)
- Deferred webhook projects: `difflab gitlab webhooks` (`P-DIFF-143`), `difflab jira webhooks` (`P-DIFF-144`)
- Permissive libraries: `@octokit/webhooks-methods`, `@octokit/webhooks-types`, `@linear/sdk/webhooks`, `standardwebhooks`
- Current webhook service: [apps/difflab-web/src/lib/server/webhooks/service.ts](../../apps/difflab-web/src/lib/server/webhooks/service.ts)
- App setup guide: [docs/integrations-and-apps.md](../../docs/integrations-and-apps.md)
