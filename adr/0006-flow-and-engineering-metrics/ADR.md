# Flow and engineering metrics in PostgreSQL

- Status: proposed
- Deciders: Difflab maintainers
- Date: 2026-12-08

## Context and Problem Statement

Teams run Difflab flows (`autospec`, `autoreview`, `automerge`, `autoblame`, and custom flows) but cannot measure automation volume, quality, spend, or delivery impact. Today, flow runs exist only as `FLOW.md`, `logs.txt`, and `sandbox_sessions` rows.

`difflab-web` needs one durable metrics store for per-flow funnels and overall engineering trends (PRs, LOC, bugs, defect rate, spend, and labor saved). Users must slice every view by `org`, `workspace`, `repo`, and `user` across `week`, `month`, and `year` back to `organizations.created_at`.

## Decision Drivers

- Keep storage inside PostgreSQL (`libs/difflab-db`) with zero extra OLAP services in OSS ([ADR 0001](../0001-self-contained-web-vs-composable-containers/ADR.md)), fronted by a swappable `MetricsStore` interface for future high-DAU OLAP backends.
- Avoid mirroring GitHub/GitLab PRs or Linear/Jira issues into Postgres. Store only `flow_runs` and deterministic `metrics_rollups`.
- Slice every metric by `organization`, `workspace`, `git_remote`, and `user` to match `AppShell` ([ADR 0002](../0002-org-team-workspace-taxonomy/ADR.md), [ADR 0003](../0003-namespaces-object-storage-and-sync/ADR.md)).
- Query `week`, `month`, and `year` history back to `organizations.created_at` with zero vendor-locked cron jobs.
- Keep local offline mode user-scoped in SQLite without Docker Compose, and drain local runs on `difflab sync`.

## Considered Options

This ADR resolves three independent design axes: storage backend, rollup strategy, and defect attribution.

### Axis 1: Storage backend

#### Option 1A: `MetricsStore` adapter + 2 PostgreSQL tables (`flow_runs`, `metrics_rollups`)

```mermaid
flowchart LR
  Sources["difflab sync + ADR 0005 webhooks + autoblame + backfill"] --> Service["MetricsService / MetricsStore interface"]
  Service -->|"Default OSS"| PG["PostgresMetricsStore (flow_runs + metrics_rollups)"]
  Service -.->|"High DAU / Enterprise"| OLAP["Future OLAP MetricsStore (ClickHouse, Tinybird, BigQuery)"]
  Service --> UI["Scoped Metrics API (org / workspace / repo / user)"]
```

##### Pros

- Uses existing PostgreSQL and Kysely in `libs/difflab-db` with only two new tables and zero mirroring of external trackers.
- Keeps all callers behind a typed `MetricsStore` interface so high-DAU deployments can swap in an OLAP backend without changing routes or UI.

##### Cons

- Future ad-hoc queries over non-flow PRs or bugs rely on the forge/tracker API or a future `OlapMetricsStore` instead of mirrored SQL tables.

#### Option 1B: Mirror external PRs, issues, and defect links into PostgreSQL (5 tables)

```mermaid
flowchart LR
  Ext["GitHub / GitLab / Linear / Jira"] -->|"Mirror all PRs & issues"| PG5["PostgreSQL (flow_runs + merged_prs + issues + defect_links + rollups)"]
  PG5 --> UI["Scoped Metrics API"]
```

##### Pros

- Supports local SQL joins over every non-flow PR and bug without calling external APIs.

##### Cons

- Duplicates data already owned by GitHub, GitLab, Linear, and Jira, adding sync complexity and drift.

#### Option 1C: Dedicated OLAP store (ClickHouse, TimescaleDB, or Tinybird) in v1

```mermaid
flowchart LR
  Sources["difflab sync + webhooks"] --> OLAP["OLAP DB (ClickHouse / Tinybird)"]
  App["difflab-web"] --> PG["PostgreSQL (tenancy & workspaces)"]
  App --> OLAP
```

##### Pros

- Compresses columnar events and runs fast ad-hoc scans at very high volume.

##### Cons

- Violates [ADR 0001](../0001-self-contained-web-vs-composable-containers/ADR.md) by adding a second database engine to OSS and self-hosted setups.

### Axis 2: Rollup strategy

#### Option 2A: Deterministic write-time buckets (atomic increments and decrements)

```mermaid
flowchart LR
  Write["Completion Event"] -->|"ON CONFLICT DO NOTHING"| Bucket["Atomic +/- on (week, month) metrics_rollups"]
  Bucket --> Read["GET /api/metrics/* (direct read)"]
```

##### Pros

- Zero cron jobs, zero `dirty` flags, and zero write-on-read latency, making it 100% OSS-portable across any host.
- Completion-only writes (`flow_runs` finished, PR `merged`, bug recorded) deduplicate cleanly via `ON CONFLICT DO NOTHING` and ADR 0005 `webhook_deliveries`.
- Handles after-the-fact defects and admin overrides with matching atomic increments and decrements in one transaction.

##### Cons

- Requires one-time SQL `GROUP BY` rebuild only after a bulk historical backfill.

#### Option 2B: Periodic cron aggregation

```mermaid
flowchart LR
  Write["Fact Write"] --> Facts["Raw Rows"]
  Cron["External Cron (every N min)"] -->|"SQL GROUP BY"| Rollups["metrics_rollups"]
  Facts --> Cron
  Rollups --> Read["GET /api/metrics/*"]
```

##### Pros

- Batches bursts of writes into one SQL `GROUP BY` per interval.

##### Cons

- Requires external scheduler infrastructure (and platform crons like Vercel Cron are not OSS-portable) and introduces dashboard staleness between runs.

#### Option 2C: Lazy refresh on read (`dirty` flag)

```mermaid
flowchart LR
  Write["Fact Write"] -->|"dirty = true"| Rollups["metrics_rollups"]
  Read["GET /api/metrics/*"] -->|"Recompute dirty rows on read"| Rollups
```

##### Pros

- Requires no external cron and avoids write-time rollup updates.

##### Cons

- Adds write-on-read latency, row-locking complexity (`FOR UPDATE SKIP LOCKED`), and `dirty` state management on every read path.

### Axis 3: Defect attribution

#### Option 3A: Hybrid — deterministic link check first, LLM `autoblame` flow fallback when unlinked

```mermaid
flowchart LR
  Bug["Bug / Revert PR"] --> Check{"Explicit link or revert?"}
  Check -->|"Yes"| Bucket["+1 defects_caused (zero LLM cost)"]
  Check -->|"No"| Blame["autoblame flow (git blame + diff)"] --> Bucket
```

##### Pros

- Zero LLM cost and instant attribution when a revert commit trailer or explicit `Fixes #PR` / issue link already exists.
- Catches unlinked real-world bugs via `autoblame` (`git blame` + bug report / fix diff -> originating PR & `flow_runs`) without mirroring external PR/issue tables.

##### Cons

- Requires maintaining both a thin deterministic link parser and the `autoblame` flow, plus human override support when `autoblame` misattributes a bug.

#### Option 3B: Deterministic link-walking only

```mermaid
flowchart LR
  Bug["Bug / Revert PR"] --> Parser["Parse revert trailer or Fixes #PR"]
  Parser -->|"Matched"| Bucket["+1 defects_caused"]
  Parser -->|"No link"| Miss["Unattributed"]
```

##### Pros

- Zero LLM token cost, instant, and fully deterministic.

##### Cons

- Misses most real-world bugs that lack an explicit link to the originating PR or commit.

#### Option 3C: LLM `autoblame` flow on every bug

```mermaid
flowchart LR
  Bug["Every Bug / Revert PR"] --> Blame["LLM autoblame flow (git blame + diff)"] --> Bucket["+1 defects_caused"]
```

##### Pros

- Single attribution code path for all bugs.

##### Cons

- Pays LLM token cost and latency even on trivial revert commits or explicitly linked issues.

## Decision Outcome

Chosen options: Option 1A (2-table PostgreSQL behind `MetricsStore`), Option 2A (deterministic write-time buckets), and Option 3A (hybrid defect attribution). Together they deliver fast scoped metrics back to `organizations.created_at` with zero external-tracker mirroring, zero cron dependencies, and accurate defect tracing for both linked and unlinked bugs.

### 1. Service, store, and DB client layering

`difflab-web` routes and sync handlers call `MetricsService`, which depends only on the `MetricsStore` interface ([ADR 0001](../0001-self-contained-web-vs-composable-containers/ADR.md)). In v1, `PostgresMetricsStore` (cloud) and `SqliteMetricsStore` (local) wrap the Kysely `DifflabDb` client (`libs/difflab-db`). High-DAU deployments swap in `OlapMetricsStore` without changing `MetricsService`, routes, or UI code.

```mermaid
flowchart TD
  subgraph Sources["Ingestion Sources"]
    Runners["Local & Sandbox Flows (difflab sync)"]
    Webhooks["Merged PR & Bug Webhooks (ADR 0005)"]
    Blame["autoblame Flow (commit -> PR -> linked issue & flow_runs)"]
    Backfill["One-time Historical Backfill (back to org created_at)"]
  end

  Sources -->|"Write completion events"| Service["MetricsService (scope, validation, labor-saved formula)"]
  ReadAPI["GET /api/metrics/* & Future Custom Reports"] <-->|"Read rollups & flow drill-downs"| Service
  Service <--> Store["MetricsStore interface"]

  subgraph PG["Default OSS: PostgresMetricsStore (single PostgreSQL DB)"]
    DB["DifflabDb Kysely client (libs/difflab-db)"] <-->|"Write & drill-down"| Flows["flow_runs table"]
    DB <-->|"Atomic increment/decrement & read (Section 4)"| Rollups["metrics_rollups table (week & month buckets)"]
  end

  subgraph OLAP["Future High-DAU: OlapMetricsStore"]
    OlapClient["OLAP Client (ClickHouse / Tinybird / BigQuery)"] <--> OlapTables["Columnar Events & Materialized Views"]
  end

  Store <-->|"Default"| DB
  Store <-.->|"High DAU"| OlapClient
```

### 2. Core data model

`flow_runs` stores typed columns for universal flow fields—including immutable executor identity (`executor_type`, `executor_id`) and attributed ownership (`owner_type`: `user` vs. `team`, `owner_user_id`, `owner_team_id`)—plus `metrics_json` for flow-specific signals. A sibling `flow_run_model_usage` table (shared on SQLite and PostgreSQL with RLS) records 1..N per-model and per-harness token/cost rows (`harness`, `model`, `tokens_input`, `tokens_output`, `tokens_cached`, `cost_usd_micros`, `calls`) per flow run so multi-model and multi-harness flows attribute spend accurately. `metrics_rollups` stores deterministic weekly and monthly bucket counters across `org`, `workspace`, `repo`, and `user`, while ownership (`user` vs. `team`), harness, and model slices compose cleanly on top of `flow_runs` and `flow_run_model_usage`.

![Core data model](./diagrams/core-data-model.png)

Source: [core-data-model.mmd](./diagrams/core-data-model.mmd).

### 3. Metric definitions

| Scope | Metrics | Source |
| --- | --- | --- |
| Autospec | Runs, executed count, execution rate, defects caused, defect rate | `flow_runs` (`flow_name = 'autospec'`), `metrics_json.executed`, `autoblame` defect increments |
| Autoreview | Runs, PRs reviewed, average cost and duration | `flow_runs` (`flow_name = 'autoreview'`) |
| Automerge | Runs, auto-merged PRs, defects or follow-ups, % PRs autorun, review cycles to auto-mergeable | `flow_runs` (`flow_name = 'automerge'`), merged-PR webhook counters, `autoblame` defect increments |
| Autoblame | Blame runs, defects attributed to flows vs. human PRs, cost and duration | `flow_runs` (`flow_name = 'autoblame'`, `metrics_json.blamed_flow_run_id` / `blamed_pr_ref`) |
| All flows (total and per-flow) | Spend (USD), tokens (input, output, cached), duration, estimated human effort saved | Typed `flow_runs` sums, `metrics_json` for custom flows, query-time formula for labor saved |
| Overall delivery (`week`, `month`, `year`) | PRs merged, LOC changed (`+added`, `-deleted`, net), bugs tracked, defect rate, total spend, total human labor saved | `metrics_rollups` (updated by `flow_runs`, merged-PR/bug webhooks, `autoblame`, and one-time backfill) + org labor baseline |

### 4. Deterministic write-time buckets and `autoblame` (zero-cron, OSS-portable)

```mermaid
flowchart TD
  Event["Completion Event (flow finished, PR merged, bug filed)"] --> Dedupe["Idempotent gate (flow_runs.id or ADR 0005 webhook_deliveries)"]
  Dedupe -->|"Duplicate retry"| Stop["No-op (zero double counting)"]
  Dedupe -->|"New event"| Buckets["Compute deterministic (week, month) bucket keys"]
  Buckets --> Upsert["Same Postgres transaction: atomic increment/decrement on metrics_rollups"]
  Upsert --> Read["GET /api/metrics/* reads metrics_rollups directly (year sums 12 months)"]
```

```mermaid
flowchart LR
  Bug["Bug Issue or Revert/Fix PR"] --> LinkCheck{"Explicit link or revert trailer?"}
  LinkCheck -->|"Yes (zero LLM cost)"| OrigFlow["Originating flow_runs (or human PR timestamp)"]
  LinkCheck -->|"No"| AutoBlame["autoblame flow (git blame / commit history -> originating PR)"]
  AutoBlame --> OrigFlow
  OrigFlow -->|"Atomic +1 defects_caused"| HistBucket["Originating (week, month) metrics_rollups bucket"]
```

- Completion-only rollups: flow runs roll up on finish, PRs roll up on `merged` (when LOC and `review_cycles` are final; open PRs stay in the forge), and bugs roll up when recorded.
- Root-cause defect attribution via `autoblame`: when a bug or revert PR arrives, `autoblame` traces the offending commit to its originating PR, linked issue, and `flow_runs`, then applies an atomic `+1` increment to `defects_caused` on that originating `(week, month)` bucket. Unlinking or overriding a defect applies a matching `-1` decrement.
- Idempotent increments and decrements: `flow_runs` uses `ON CONFLICT DO NOTHING RETURNING id` and external webhooks use ADR 0005 `webhook_deliveries` uniqueness, so retries never double-count.
- Generic `metrics_json` rollup rule: `number` keys sum into `counters_json.custom.<key>`, `boolean` keys increment `counters_json.custom.<key>` by `1` when `true` (`0` when `false`), and `string`/`object`/`array` keys remain on `flow_runs.metrics_json` only for drill-down. `PostgresMetricsStore` applies deltas inside a row-locked `FOR UPDATE` transaction using a shared TypeScript reducer, and `SqliteMetricsStore` runs that same reducer directly over local `flow_runs` rows (no SQLite rollup table required).
- Zero cron or dirty flags: reads hit `metrics_rollups` directly with no background worker, no Vercel Cron, and no write-on-read refresh ([ADR 0001](../0001-self-contained-web-vs-composable-containers/ADR.md)).
- Historical backfill: one-time historical imports (back to `organizations.created_at`) paginate forge/tracker history once and populate `metrics_rollups` for historical weeks and months.
- Yearly buckets: yearly views are not stored separately. `GET /api/metrics/*` sums the 12 monthly rows on read.

### 5. Scope slicing, time ranges, and labor-saved derivation

```mermaid
flowchart LR
  Nav["AppShell Scope (org -> workspace -> repo -> user/bot)"] --> Query["GET /api/metrics/*"]
  Range["Granularity (week | month | year) + Range (back to org created_at)"] --> Query
  Query -->|"week or month"| Rollups["metrics_rollups"]
  Query -->|"year (sum 12 months)"| Rollups
  Rollups --> Formula["Apply org labor-saved formula (flow counts + PR LOC + hourly rate)"]
  Formula --> View["Metrics UI (Overview, Flows, History)"]
```

- Routes (`/[owner]/metrics` and `/[owner]/[workspace]/metrics`) reuse `AppShell` selectors (`owner`, `workspace`, `repoFilter`, and optional `?user=` or `bot`).
- Automated runs follow [ADR 0007](../0007-bot-and-human-attribution-model/ADR.md) so user-scoped views include `difflab-io` bot flows attributed to that user.
- Estimated human labor saved never comes from CI minutes. The API derives it from completed flow counts, output size (such as PR LOC), and org baseline configuration.

### 6. Flow instrumentation and harness usage capture

Both local autonomous flows and remote sandbox flows run `difflab-flow` `go` and use the same `flow_runs` schema. Lifecycle and outcome tracking run through Difflab MCP across every harness. Exact tokens and USD spend require a host-level `UsageCollector` outside the prompt (harness-native hook, OTEL receiver, or sandbox proxy), not agent-level `difflab-hooks` (`HOOK.md`). Zero per-harness packages are published: `difflab init` (and `difflab doctor --fix`) registers optional local hooks that invoke `difflab metrics hook --harness <name>` inside `difflab-cli`.

```mermaid
flowchart TD
  Start["/difflab-flow go or difflab flow go (local or remote_sandbox)"] --> MCPStart["Difflab MCP flow_event (kind: start) -> insert flow_runs (running)"]
  MCPStart --> Agent["Agent executes flow steps + optional flow_event (kind: phase)"]
  Agent --> AttrSkill["difflab-attribution skill -> score human_contribution & attribution_json (ADR 0007)"]
  AttrSkill --> MCPFinish["Difflab MCP flow_event (kind: finish) -> status, duration, branch, PR/issue, metrics_json, attribution"]
  Agent -.->|"Host process outside LLM"| Collector["UsageCollector (difflab init hook, OTEL gen_ai.usage, or sandbox proxy)"]
  Collector -->|"difflab metrics hook --harness <name>"| SQLite["local.sqlite flow_runs (tokens_*, cost_usd_micros)"]
  MCPFinish --> SQLite
  SQLite -->|"difflab sync -> POST /api/workspaces/{key}/sync/commit"| PG["MetricsService -> MetricsStore"]
```

| Harness | Lifecycle and outcomes | Token and USD spend capture (host-level) | Fallback when unavailable |
| --- | --- | --- | --- |
| `agy` | Difflab MCP (`flow_event`: `start` / `phase` / `finish`) | Host hook or `transcript.jsonl` usage reader, or sandbox OTEL/proxy | `tokens_*` and `cost_usd_micros` stay `null` |
| `claude` | Difflab MCP | `Stop` / `SessionEnd` hook reading JSONL `usage`, or native OTEL `gen_ai.usage.*` | `null` |
| `codex` | Difflab MCP | Session JSONL usage log, CLI JSON output, or OTEL | `null` |
| `opencode` | Difflab MCP | OpenCode plugin (`session.idle` message usage) or OTEL | `null` |
| `pi` | Difflab MCP | Pi extension post-run usage hook or OTEL | `null` |
| `cursor` | Difflab MCP | Cursor host hook where exposed, or org LLM proxy | `null` |

- Setup: `difflab init` (and `difflab doctor --fix`) registers local hook entries automatically: one-line shell hooks in harness settings for `agy`, `claude`, `codex`, and `cursor`, and a small generated local shim for `opencode` and `pi`.
- Packaging: zero separate harness packages are published. All usage parsing lives inside `difflab-cli` behind `difflab metrics hook --harness <name>`.
- Optionality: hooks are strictly optional. Without them, MCP still records runs, status, duration, attribution, and defects while `tokens_*` and `cost_usd_micros` remain `null`.

### 7. Local-to-remote drain via `difflab sync`

```mermaid
flowchart LR
  Local["Local Flow (CLI / MCP)"] --> SQLite["local.sqlite flow_runs (user-scoped, synced_at = null)"]
  SQLite -->|"difflab sync -> POST /api/workspaces/{key}/sync/commit"| Commit["difflab-web Sync Commit"]
  Commit -->|"Upsert by UUID -> update metrics_rollups"| PG["Cloud PostgreSQL"]
  Commit -->|"Return acceptedFlowRunIds -> stamp synced_at"| SQLite
```

- Local mode needs zero Docker Compose services and is user-scoped by default.
- `difflab sync` is the explicit cutoff between local-only and remote metrics. Unlinked workspaces stay local until synced.
- Overall PR, LOC, bug, and defect-rate metrics rely on [ADR 0005](../0005-inbound-webhooks-linear-and-github/ADR.md) webhooks and backfill, so they require a hosted or self-hosted `difflab-web` server.

### Positive Consequences

- Delivers per-flow and overall delivery metrics with only two new tables (`flow_runs`, `metrics_rollups`), zero external-tracker mirroring, and zero cron dependencies.
- Delegates defect root-cause tracing to an `autoblame` flow (`commit -> PR -> linked issue & flow_runs`) instead of brittle regex heuristics.
- Tracks `flow_rev` on every run so teams can compare quality and spend across flow revisions, while `MetricsStore` keeps the door open for a high-DAU OLAP backend.

### Negative Consequences

- Adds `flow_runs` and `metrics_rollups` tables, `MetricsStore` adapter, and an `autoblame` flow definition.
- Requires local and sandbox runners to record `flow_runs` via Difflab MCP before calling `difflab sync`.
- Future ad-hoc mining over non-flow PRs or bugs requires querying the forge/tracker or enabling `OlapMetricsStore`.

### Open Unknowns

- Default per-flow baseline minutes and hourly rate for new organizations.
- Trigger policy and confidence threshold for `autoblame` (for example, auto-run on every `bug` issue vs. on revert/hotfix PRs only).
- Whether headline "% of PRs autorun" counts any flow (`autospec`, `autoreview`, or `automerge`) with per-flow breakdown on hover.
- Follow-up ADR: reverse (`remote -> local`) `flow_runs` sync for offline history on new machines, including `difflab logout` purge and multi-account isolation rules.

## References

- [ADR 0001: Self-contained `difflab-web` with injected execution adapters](../0001-self-contained-web-vs-composable-containers/ADR.md)
- [ADR 0002: Organization, Team, and Workspace taxonomy](../0002-org-team-workspace-taxonomy/ADR.md)
- [ADR 0003: Unified personal and org namespaces, UUID-scoped object storage, and per-user two-way sync](../0003-namespaces-object-storage-and-sync/ADR.md)
- [ADR 0004: Cloud-agnostic `mise.toml` workstations, declarative `SandboxProvider` backends, and user-selectable mux sessions](../0004-workstations-sandboxes-and-remote-flows/ADR.md)
- [ADR 0005: Inbound webhooks for Linear, Jira, GitHub, and GitLab events](../0005-inbound-webhooks-linear-and-github/ADR.md)
- [ADR 0007: Bot and human attribution model across plans, reviews, flows, and metrics](../0007-bot-and-human-attribution-model/ADR.md)
