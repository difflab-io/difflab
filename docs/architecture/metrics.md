# Flow metrics and bot attribution: software architecture

## Overview

Difflab tracks flow automation performance (`autospec`, `autofix`, `autoreview`, `automerge`, `autoblame`, and custom flows) and overall engineering delivery trends across `org`, `workspace`, `repo`, `ownerType` (`user` vs. `team`), `harness`, and `model` scopes back to `organizations.created_at`. Local flows write user-scoped `flow_runs` and `flow_run_model_usage` rows into `local.sqlite` via MCP `flow_event` and optional host hooks (`difflab metrics hook`), then drain into cloud PostgreSQL on `difflab sync` (`POST /api/workspaces/:key/sync/commit`).

## Design

```mermaid
flowchart TD
  MCP["Difflab MCP flow_event (start | phase | finish)"] --> SQLite["SqliteMetricsStore -> local.sqlite (flow_runs, flow_run_model_usage)"]
  Hook["difflab metrics hook --harness <name>"] -.->|"tokens_* & cost_usd_micros"| SQLite
  SQLite -->|"Local-only mode (no PG)"| Service["MetricsService (scope, labor-saved formula, overrides)"]
  SQLite -->|"difflab sync -> /sync/commit"| Service
  Webhooks["ADR 0005 Webhooks (merged PR, bug, revert)"] -->|"Link check -> autoblame fallback"| Service
  Service <--> Store["MetricsStore interface"]
  Store <--> PG["PostgresMetricsStore -> DifflabDb (flow_runs, flow_run_model_usage, metrics_rollups)"]
  Store <-.->|"High DAU"| OLAP["Future OlapMetricsStore"]
  UI["Metrics UI (/[owner]/metrics & /[owner]/[workspace]/metrics)"] <-->|"GET /api/metrics & PATCH /api/metrics/:flowRunId"| Service
```

### Core contracts

- Local-only mode (no PostgreSQL): `SqliteMetricsStore` reads `flow_runs` and `flow_run_model_usage` directly from `$DIFFLAB_HOME/local.sqlite` and runs the shared TypeScript rollup reducer on read to populate the Analytics and Data tabs (runs, status, duration, per-model/harness spend and tokens, labor saved, and any PR/bug/LOC metadata linked on runs). Overall non-flow PR and bug webhooks require a hosted or self-hosted PostgreSQL deployment.
- Storage: `flow_runs` (`0011_flow_runs`) and `flow_run_model_usage` (`0013_flow_ownership_and_model_usage`, RLS in `0014_flow_run_model_usage_rls`) live in both SQLite and PostgreSQL, while `metrics_rollups`, `bot_principals`, and `user_external_identities` live in PostgreSQL (`0012_metrics_rollups_and_attribution`) with org-scoped RLS.
- Rollups: `PostgresMetricsStore` applies atomic increments and decrements inside a row-locked `FOR UPDATE` transaction on completion events (`ON CONFLICT DO NOTHING` deduplication), covering both completed flow runs and non-flow delivery events (`MergedPrMetricEvent`, `BugMetricEvent`). `number` keys in `metrics_json` sum into `counters_json.custom`, `true` booleans increment by `1`, and strings/objects remain on `flow_runs` only. Yearly views sum 12 monthly rows on read.
- Attribution: `executor_type` and `executor_id` are immutable (`users.id` or `bot_principals.id`). `difflab-attribution` separates execution from ownership (`owner_type: 'user' | 'team'`, `owner_user_id`, `owner_team_id`) and scores `human_contribution` and `attribution_json` from session and artifact evidence. Org admins can override attribution or dismiss false-positive `autoblame` defects via `PATCH /api/metrics/:flowRunId`.

## References

- [ADR 0006: Flow and engineering metrics in PostgreSQL](../../adr/0006-flow-and-engineering-metrics/ADR.md)
- [ADR 0007: Bot and human attribution model](../../adr/0007-bot-and-human-attribution-model/ADR.md)
- [PRD 0002: Flow and engineering metrics](../../prd/0002-flow-and-engineering-metrics/README.md)
