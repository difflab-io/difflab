# Remote Flows: Dispatch, Inbound Webhooks, Store Sync, Live Progress, and Attach

- **Status:** deprecated (superseded by [ADR 0009](../0009-sandbox-connectrpc-service-and-persistence-split/ADR.md) for sandbox execution, streaming, and zero-SSH boundaries, and [ADR 0010](../0010-inbound-webhooks-and-event-dispatch/ADR.md) for Kubernetes-forward inbound webhooks and event dispatch)
- **Deciders:** Difflab maintainers
- **Date:** 2026-12-09

## Context and Problem Statement

With sandbox workstations, providers, lifecycle, LLM auth, and secrets defined in [ADR 0004](../0004-sandboxes/ADR.md), Difflab needs one cohesive architecture for **remote flows**—covering both interactive CLI launches (`difflab flow go <flow> --remote`) and autonomous inbound webhook triggers from **Linear**, **Jira** (Cloud and Data Center), **GitHub**, and **GitLab**, plus store reconstruction, live Web UI progress, and interactive terminal attachment (`difflab sandbox attach`).

Per [ADR 0001](../0001-self-contained-web-vs-composable-containers/ADR.md), `/api/webhooks/*` and `/api/sandboxes/*` live inside `apps/difflab-web` (Vercel serverless in hosted mode) with zero always-on queue daemons or WebSocket gateways in the OSS repo.

## Decision Drivers

- **Local/remote parity:** The same `difflab flow go` command, `.difflab` symlink layout, MCP tools (`project_context`, `scaffold`, `log_append`), and flow definitions (`~/.difflab/flows/*.md`) work unchanged whether running in a developer's local machine sandbox (dedicated Herdr session `difflab` or local Docker) or on a remote VM.
- **Fast, verified, idempotent webhook ingestion:** Acknowledge HTTP `2xx` within provider timeouts (e.g., GitHub 10s), verify every delivery before trusting payload fields, deduplicate retries in PostgreSQL, and support both 1-click multi-tenant App installs and zero-app manual webhook URLs.
- **Zero stateful streaming or broker infra on Vercel:** Flow progress updates and async webhook handoffs must work cleanly on Vercel serverless without always-on OSS brokers or WebSockets.
- **Strict tenant isolation on remote disk:** Remote sandboxes reconstruct only the caller's (or mapped bot actor's) `(organization_id, user_id)` store—never personal or other-org workspaces.
- **Seamless interactive attach:** Developers using Herdr attach natively without nested Herdr-in-Herdr; `tmux` and plain-terminal users attach directly over SSH.

## Considered Options

### Axis 1: Triggering and dispatching remote flows (CLI + inbound webhooks)

```mermaid
flowchart LR
  subgraph A["Option 1A (Chosen): CLI + WebhookAdapter + Async Dispatch"]
    CLIA["CLI: difflab flow go --remote"] --> AcqA["POST /api/sandboxes/acquire"]
    ExtA["Linear / Jira / GitHub / GitLab"] --> HookA["/api/webhooks/:provider(/:id) + Postgres dedupe"]
    HookA -->|"202 Accepted -> async handoff"| AcqA
  end
  subgraph B["Option 1B: Synchronous Inline Execution"]
    ExtB["Webhook"] --> SyncB["Cold-start VM inline (>10s timeout -> retry storm)"]
  end
```

#### Option 1A: Unified `SandboxHandle` dispatch from CLI + `WebhookAdapter` with dual app/per-integration routes, Postgres delivery log, and async handoff

##### Pros

- Both CLI (`dispatchFlowToSandbox`) and automated webhooks converge on the same `POST /api/sandboxes/acquire` contract ([ADR 0004](../0004-sandboxes/ADR.md)).
- Isolates provider auth quirks (GitLab static token, Linear replay window, Jira HMAC/JWT, GitHub HMAC) inside thin `WebhookAdapter`s; per-integration URLs (`/api/webhooks/:provider/:id`) bind secrets to one tenant before reading payload fields.
- Deduplicates retries via PostgreSQL unique `(provider, integration_id, delivery_key)` with zero extra OSS services.

##### Cons

- Hosted serverless needs a durable async handoff (managed queue or DB sweeper) after returning `202 Accepted`.
- Requires maintaining four small adapters and secret encryption (`DIFFLAB_ENCRYPTION_KEY`).

#### Option 1B: Synchronous inline execution inside `/api/webhooks/*`

##### Pros

- No delivery log or async handoff layer.

##### Cons

- Exceeds GitHub (10s) and Vercel timeouts during VM cold starts, causing retry storms and duplicate runs.

#### Option 1C: Standalone webhook worker and message broker in OSS repo

##### Pros

- Native long-lived worker retries and dead-letter queues.

##### Cons

- Violates [ADR 0001](../0001-self-contained-web-vs-composable-containers/ADR.md) by adding always-on multi-service orchestration to OSS and self-hosted setups.

---

### Axis 2: Artifact store reconstruction on remote sandboxes

```mermaid
flowchart LR
  subgraph A["Option 2A (Chosen): Scoped difflab sync"]
    TokA["Scoped token (orgId + userId)"] --> SyncA["difflab sync (SHA-256 delta)"]
    SyncA --> DiskA["VM ~/.difflab + repo/.difflab symlink"]
  end
  subgraph B["Option 2B: Shared Network Filesystem"]
    NFSA["NFS / EFS / GCS FUSE"] --> MountB["Remote mount on VM"]
  end
```

#### Option 2A: Scoped `difflab sync` onto persistent VM disk + standard `difflab init` symlink

##### Pros

- Identical `repo/.difflab -> ~/.difflab/workspaces/<key>/<repoSlug>` symlink as local mode, so agents and MCP tools work unchanged.
- Scoped strictly to `(organization_id, user_id)` with fast SHA-256 delta pulls on subsequent wakes.
- Cloud-agnostic—works on GCE, `ssh-pool`, and custom `webhook`/`script` hosts with zero NFS/FUSE dependencies.

##### Cons

- Requires a background sync heartbeat during flow execution and a final sync on exit.

#### Option 2B: Shared network filesystem (NFS / EFS / GCS FUSE)

##### Pros

- Instant file visibility without explicit sync steps.

##### Cons

- Cloud-specific, fragile POSIX/symlink semantics, and poor latency across regions or self-hosted `ssh-pool` hosts.

---

### Axis 3: Live flow progress in Web UI

```mermaid
flowchart LR
  subgraph A["Option 3A (Chosen): Heartbeat Sync + 304 Polling"]
    VM["VM 15s difflab sync + trap EXIT"] --> Obj["S3 / GCS + Postgres"]
    Obj -->|"If-None-Match (5-10s)"| UI["difflab-web (304 = 0 reads)"]
  end
  subgraph B["Option 3B: Real-Time WebSocket / SSE Streaming"]
    VMB["VM Agent PTY"] --> GW["Stateful Streaming Gateway"]
    GW --> UIB["Web UI Live Terminal"]
  end
```

#### Option 3A: 15-second background `difflab sync` heartbeat (+ `trap EXIT` sync) + `304 If-None-Match` Web UI polling

##### Pros

- Zero WebSocket infrastructure required on Vercel serverless; unchanged artifacts return `304 Not Modified` with zero object-storage reads.
- Persists `FLOW.md`, `PLAN.md`, `REVIEW.md`, and per-step `logs.txt` durably in object storage alongside [ADR 0003](../0003-namespaces-object-storage-and-sync/ADR.md).

##### Cons

- 5–15 second update lag in the Web UI (mitigated by `difflab sandbox attach` for live terminal interaction).

#### Option 3B: Real-time WebSocket / SSE terminal and log streaming

##### Pros

- Sub-second live output in the browser.

##### Cons

- Requires a stateful streaming gateway outside Vercel serverless; deferred as an additive enhancement (`DIFF-354`).

---

### Axis 4: Interactive terminal attachment

#### Option 4A: Native Herdr remote machine when `mux=herdr`, direct `ssh -t` for `tmux` or plain terminals

##### Pros

- Avoids nested Herdr-in-Herdr while preserving full native Herdr UX and zero-TOFU SSH User CA auth.
- `tmux` users get single-command `ssh -t` attach into `tmux new-session -A -s <session>`.

##### Cons

- Maintains two thin attach branches in `difflab sandbox attach`.

#### Option 4B: Always wrap attach in `ssh -t`

##### Pros

- Single code path.

##### Cons

- Causes nested Herdr-in-Herdr keybinding conflicts when launching from a local Herdr pane.

---

## Decision Outcome

Chosen options: **1A**, **2A**, **3A**, and **4A**.

### 1. CLI remote flow dispatch and sync lifecycle

```mermaid
sequenceDiagram
  participant User
  participant CLI as difflab CLI (dispatchFlowToSandbox)
  participant API as difflab-web /api/sandboxes
  participant VM as Remote Sandbox VM
  participant Obj as S3 / GCS + Postgres

  User->>CLI: difflab flow go autospec -p prompt --remote
  CLI->>API: POST /api/sandboxes/acquire (org, workspace, pubkey, mux, flowRunId)
  API-->>CLI: SandboxHandle (cert, hostPublicKey, mux, needsBootstrap)
  CLI->>CLI: Write cert, known_hosts, ssh/config (0600) + local FLOW.md metadata
  CLI->>VM: Zero-TOFU SSH -> start herdr or tmux session
  opt needsBootstrap == true
    VM->>VM: difflab sandbox bootstrap --instance INSTANCE
  end
  VM->>Obj: Initial difflab sync (scoped orgId + userId)
  VM->>VM: Agent executes /difflab-flow go FLOW (writes FLOW.md, PLAN.md, REVIEW.md, logs.txt)
  loop Every 15s + on trap EXIT
    VM->>Obj: difflab sync (delta upload, sync-only token)
  end
  Note over VM: VM holds no control-plane lifecycle token and routine stop is local idle shutdown
```

- **Prompt inputs:** `difflab flow go <flow> [prompt...] [-p [text]]` accepts positional text, `-p "<text>"`, or multi-line stdin (`-p` / `-p -`), building `/difflab-flow go <flow>\n\n<prompt>` for the remote agent.
- **Execution metadata in `FLOW.md`:** `dispatchFlowToSandbox` records a plain Markdown line (`- **Execution:** remote (<provider>, <instanceName>, mux <herdr|tmux>, session <session>)` or `local (<host|docker>, mux <herdr|tmux>)`) so remote runs render in the Web UI without schema changes.
- **Per-step logging:** `difflab-flow` requires each step to load its handler's verb workflow (`references/workflows/<verb>.md`) and log step/phase transitions via `log_append` against the physical store path.
- **Interactive attach:** `difflab sandbox attach` refreshes the short-lived SSH User CA cert and `$DIFFLAB_HOME/.difflab/ssh/config`, connecting via Herdr's native remote machine (`mux=herdr`) or `ssh -t` (`mux=tmux`).

### 2. Inbound webhook onboarding (`/<org>/settings/integrations`)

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

### 3. Provider verification and routing matrix

| Provider | Route Mode | Verification | Delivery Key (Idempotency) | Tenant Routing |
| --- | --- | --- | --- | --- |
| **GitHub** | `/api/webhooks/github` or `.../github/:id` | `X-Hub-Signature-256` (HMAC-SHA256 raw body) | `X-GitHub-Delivery` | `installation.id` or `integration_id` + `repository.full_name` |
| **Linear** | `/api/webhooks/linear` or `.../linear/:id` | `Linear-Signature` (HMAC-SHA256) + `webhookTimestamp` (~60s window) | `Linear-Delivery` | `organizationId` + `data.teamId` (or `integration_id`) |
| **GitLab** | `/api/webhooks/gitlab/:id` (per-integration) | Timing-safe `X-Gitlab-Token` (HTTPS required; no body HMAC) | `X-Gitlab-Event-UUID` (fallback: body SHA-256) | `integration_id` + `project.id` / `path_with_namespace` |
| **Jira** (Cloud & DC) | `/api/webhooks/jira/:id` (per-integration) | `X-Hub-Signature` (HMAC-SHA256) or Atlassian JWT | `X-Atlassian-Webhook-Identifier` or hash of `(integration_id, event, issue.id, timestamp)` | `integration_id` + `cloudId`/host + `project.key` |

### 4. Webhook ingestion and async sandbox dispatch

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

### 5. Webhook data model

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
- **Secret isolation:** `secret_ciphertext` is never returned by read APIs, and the sandbox VM holds only a sync-scoped token—never control-plane lifecycle credentials.

### Positive Consequences

- CLI launches and all four webhook providers share one `SandboxHandle` contract, store-sync loop, and Web UI progress model.
- Zero-change compatibility for existing Difflab skills, MCP tools, and `.difflab` store layouts with zero WebSocket servers or NFS mounts.
- GitLab static tokens and Jira Cloud/DC quirks stay isolated inside thin provider adapters.

### Negative Consequences

- Adds `webhook_integrations`, `webhook_trigger_rules`, and `webhook_deliveries` migrations in `libs/difflab-db` and requires a hosted durable async handoff (e.g., QStash, Cloud Tasks, or DB sweeper) after `202 Accepted`.
- Web UI progress updates lag by up to one sync/poll interval (5–15s) until optional streaming (`DIFF-354`) lands.

### Open Unknowns

- Exact trigger-rule filter schema (`filter_json`) for labels, `@difflab` mentions, PR/MR events, and state transitions.
- Actor attribution when an external Linear/Jira/GitHub/GitLab author has no linked Difflab user.
- Whether Jira Cloud Forge/Marketplace distribution is needed later alongside standard webhooks.
- Retention and payload-redaction policy for `webhook_deliveries`.

## References

- [ADR 0001: Self-contained `difflab-web` with injected execution adapters](../0001-self-contained-web-vs-composable-containers/ADR.md)
- [ADR 0003: Unified personal and org namespaces, UUID-scoped object storage, and per-user two-way sync](../0003-namespaces-object-storage-and-sync/ADR.md)
- [ADR 0004: Sandboxes: Workstations, Infra-Agnostic Execution, Lifecycle, LLM Providers, and Secrets](../0004-sandboxes/ADR.md)
