---
title: 'Kubernetes-forward inbound webhooks, atomic Postgres dispatch, loop prevention, and edge routing'
status: proposed
deciders: 'Difflab maintainers'
date: '2026-12-31'
---

# Kubernetes-forward inbound webhooks, atomic Postgres dispatch, loop prevention, and edge routing

## Context and Problem Statement

[ADR 0005](../0005-remote-flows/ADR.md) designed inbound webhooks for Vercel serverless functions and GCE virtual machines. That design assumed slow VM startup, cloud-specific queues (QStash or GCP Cloud Tasks), polling, and SSH terminal attach.

Under [ADR 0009](../0009-sandbox-connectrpc-service-and-persistence-split/ADR.md), `difflab-web` runs as a single container on Kubernetes with in-process `libs/difflab-sandbox` orchestration backed directly by Postgres (`execution_jobs`) and Kubernetes (`agent-sandbox` / `k8s-job`). Four gaps remain:

1. Cloud queues (Cloud Tasks, SQS, QStash) break multi-cloud and self-hosted portability.
2. Actions by `difflab[bot]` or configured `bot_principals` create new webhooks that can trigger infinite loops.
3. Hosted `preview-*` stacks use Envoy Gateway OIDC login, which blocks unauthenticated webhook senders unless webhook paths are explicitly carved out.
4. `webhook_deliveries` has no payload redaction, automatic retention cleanup, or safe manual retry path.

If Difflab leaves these gaps open, webhooks remain tied to serverless queues, risk runaway bot loops, and grow audit tables without bound.

## Decision Drivers

- Keep webhook ingestion cloud-agnostic with zero external message brokers, cloud queues, or inter-service outbox sweepers.
- Reply to external webhook senders in under 1 second after making sure that the raw-byte signature is valid.
- Record `webhook_deliveries` and enqueue `execution_jobs` atomically in Postgres without launching duplicate sandboxes.
- Stop infinite bot-triggered feedback loops across GitHub, Linear, and Standard Webhooks.
- Use permissive open-source libraries (`MIT` or `Apache-2.0`) instead of custom cryptography or per-sender webhook code.
- Work behind Kubernetes Envoy Gateway preview protection on `prod`, `dev`, and `preview-*`.
- Keep `webhook_deliveries` redacted, bounded in size, and auditable.

## Considered Options

### Axis 1: Handoff From Inbound Webhook to `execution_jobs`

```mermaid
flowchart TD
  A1["Axis 1: Webhook Async Handoff"]
  A1 -->|"Chosen: atomic Postgres tx, zero extra infra"| O1A["Atomic Postgres Enqueue Inside difflab-web"]
  A1 -->|"Rejected: vendor lock-in"| O1B["Managed Cloud Queue (Cloud Tasks / SQS / QStash)"]
  A1 -->|"Rejected: heavy Day 1 ops"| O1C["Dedicated Broker (RabbitMQ / Kafka)"]
```

#### Option 1A: Atomic Postgres Enqueue Inside `difflab-web` (Chosen)

After verifying the raw-byte signature, `difflab-web` writes `webhook_deliveries` and enqueues the matching `execution_jobs` row (`idempotency_key = delivery_key`, `dedupe_key = workspace:target:flow`) inside **one atomic Postgres transaction** through `libs/difflab-sandbox` (`SandboxOrchestrator.dispatchJob`), then returns `202 Accepted`. After commit, `difflab-web` fires `WakeBus` (`pg_notify`) or starts asynchronous Kubernetes sandbox acquisition (`agent-sandbox` / `k8s-job`). Because `difflab-web` writes directly to Postgres with no separate `difflab-sandbox-api` network hop, no `retry_pending` outbox sweeper is needed; any transient Kubernetes API failure leaves the `execution_jobs` row durable for retry or admin replay.

##### Pros

- Needs zero external queue infrastructure and zero inter-service outbox retry sweepers across `kind`, enterprise Kubernetes, and hosted SaaS.
- Guarantees `webhook_deliveries` and `execution_jobs` never diverge because both commit in one Postgres transaction.
- Retries never create duplicate sandboxes because `execution_jobs` enforces `UNIQUE (organization_id, idempotency_key)` and an active partial unique index on `dedupe_key`.

##### Cons

- Ties webhook ingestion and `execution_jobs` enqueueing to the same Postgres database availability (acceptable because webhook delivery audit rows already require Postgres).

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

Include `/api/webhooks/` (alongside `/api/sandboxes/runners/` and `/api/healthz` per [ADR 0009](../0009-sandbox-connectrpc-service-and-persistence-split/ADR.md)) in `difflab-web`'s Envoy Gateway `EdgeAuth.PublicPaths`. External senders bypass edge OIDC login and rely on raw-byte cryptographic signature verification inside `difflab-web`. Keep shared GitHub and Linear Apps pointed at stable `prod` and `dev` URLs. Test ephemeral `preview-*` stacks with signed synthetic deliveries or per-integration manual URLs (`/api/webhooks/:provider/:id`).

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

Difflab adopts options 1A, 2A, 3A, and 4A. Inbound webhooks run inside `difflab-web` against Postgres and `libs/difflab-sandbox` with zero cloud queues, zero inter-service outbox sweepers, deterministic loop guards, Envoy `PublicPaths` routing, and redacted delivery logs.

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

  subgraph Server["3. Difflab Server"]
    Web["difflab-web (+ libs/difflab-sandbox)"]
  end

  subgraph Data["4. Persistence & Compute"]
    PG["Postgres"]
    K8s["K8s Sandboxes (agent-sandbox / k8s-job)"]
  end

  GH -->|"HTTPS + @octokit/webhooks-methods"| Envoy
  Lin -->|"HTTPS + @linear/sdk/webhooks"| Envoy
  Std -->|"HTTPS + standardwebhooks"| Envoy
  Envoy -->|"HTTPS (PublicPaths bypass)"| Web

  Web -->|"1 atomic tx: deliveries + execution_jobs + NOTIFY"| PG
  Web -->|"Async acquire (no SSH)"| K8s
```

### 2. Ingestion, Loop Guard, and Atomic Enqueue Flow

```mermaid
sequenceDiagram
  participant Ext as "Webhook Provider"
  participant Web as "difflab-web (+ libs/difflab-sandbox)"
  participant PG as "Postgres"
  participant K8s as "K8s API (kind / BYO / GKE)"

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
      Web->>PG: 1 atomic tx: insert execution_jobs (idempotency_key=delivery_key, dedupe_key=target+flow) + mark delivery dispatched + NOTIFY
      Web-->>Ext: 202 Accepted (dispatched)
      Web--)K8s: Async acquire SandboxClaim / Job (org-wide webhook job -> remote K8s)
    end
  end
```

### 3. Webhook Data Model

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
    text status "received | verified_ping | dispatched | ignored | failed"
    text suppressed_reason "nullable: bot_actor | origin_marker | active_run | cooldown"
    jsonb payload_summary_json "redacted metadata for UI and replay"
    text dispatch_job_id
    text error_message
    text request_id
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
- Deferred adapters: GitLab (`P-DIFF-143`, `@gitbeaker/rest` `MIT`) and Jira (`P-DIFF-144`, `jose` `MIT`) live in separate projects and plug into `defineWebhookAdapter`.
- Admin replay (`POST /api/webhooks/deliveries/:id/replay`): Lets an org admin re-evaluate saved `payload_summary_json` and enqueue a job via `SandboxOrchestrator.dispatchJob` with a fresh idempotency key (`<delivery_key>:replay:<epochMs>`).

### 5. Security, Edge Routing, and Observability

- Make sure that every signature matches the raw request bytes before parsing JSON. Never return `secret_ciphertext` from read APIs.
- Carve `/api/webhooks/` out of Envoy Gateway OIDC via `EdgeAuth.PublicPaths`.
- Run the daily 30-day retention cleanup under a Postgres advisory transaction lock (`pg_try_advisory_xact_lock`) so only one `difflab-web` replica deletes expired rows on each tick.
- Emit JSONL wide-event logs (`logx.ts`, `DIFFLAB_LOG=info`, `DIFFLAB_LOG_FORMAT=jsonl`) with `x-request-id` traced from inbound webhook through `execution_jobs` enqueue and K8s sandbox execution. Emit canonical failure events (`webhook.dispatch_failed`, `sandbox.acquire_failed`) for Cloud Logging alerts and optional `DIFFLAB_ALERT_WEBHOOK_URL` posts.
- Keep `difflab-web` free of cloud queue SDKs (`@google-cloud/tasks`, `@aws-sdk/client-sqs`, QStash).

### Positive Consequences

- Removes cloud queue lock-in and eliminates inter-service outbox retry sweepers by committing deliveries and jobs atomically in Postgres.
- Stops bot-echo loops and displays clear skip reasons in the Webhooks UI.
- Bounds delivery table growth through redaction and 30-day cleanup.

### Negative Consequences

- Adds audit, redaction, and request-correlation columns to `webhook_deliveries` and `cooldown_seconds` / `allow_bot_actors` to `webhook_trigger_rules`.
- Runs a lightweight daily retention timer inside `difflab-web` that stops cleanly on `SIGTERM`.

### Open Unknowns

- Default per-rule cooldown window (60 seconds vs. 300 seconds) for rapid PR push bursts.
- Exact normalized fields expected by `/api/webhooks/standard/:id`.

## Decision History

- `2026-12-28`: Adopted Postgres-backed webhook ingestion, loop prevention, Envoy `PublicPaths` routing, and redacted delivery retention with manual admin replay. Status remains `proposed`.
- `2026-12-31`: Replaced ConnectRPC `DispatchJob` + `retry_pending` outbox sweeper and `/api/integrations/sandbox/callback` with atomic Postgres enqueueing inside `difflab-web` (`libs/difflab-sandbox` `SandboxOrchestrator.dispatchJob`) to align with [ADR 0009](../0009-sandbox-connectrpc-service-and-persistence-split/ADR.md). Status remains `proposed`.

## References

- Superseded decision: [ADR 0005](../0005-remote-flows/ADR.md)
- Companion sandbox and Kubernetes decision: [ADR 0009](../0009-sandbox-connectrpc-service-and-persistence-split/ADR.md)
- Bot attribution model: [ADR 0007](../0007-bot-and-human-attribution-model/ADR.md)
- Deferred webhook projects: `difflab gitlab webhooks` (`P-DIFF-143`), `difflab jira webhooks` (`P-DIFF-144`)
- Permissive libraries: `@octokit/webhooks-methods`, `@octokit/webhooks-types`, `@linear/sdk/webhooks`, `standardwebhooks`
- Current webhook service: [apps/difflab-web/src/lib/server/webhooks/service.ts](../../apps/difflab-web/src/lib/server/webhooks/service.ts)
- App setup guide: [docs/integrations-and-apps.md](../../docs/integrations-and-apps.md)
