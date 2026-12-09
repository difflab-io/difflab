# Flow and engineering metrics in PostgreSQL with fact tables, rollups, and scope slicing

- **Status:** proposed
- **Deciders:** Difflab maintainers
- **Date:** 2026-12-08

## Context and Problem Statement

Teams running Difflab flows (`autospec`, `autoreview`, `automerge`, and custom flows) need visibility into automation volume, quality, cost, and delivery impact. Today, flow runs live only as Markdown artifacts (`FLOW.md`, `logs.txt`) and `sandbox_sessions` rows, with no durable metrics model for token spend, cost, duration, PR outcomes, defects, or human effort saved.

Without a dedicated metrics architecture, `difflab-web` cannot show per-flow funnel metrics, overall engineering delivery trends (PRs, LOC, bugs, defect rate, spend, labor saved) sliced by week/month/year back to organization creation, or consistent filtering across the topnav `org / workspace / repo / user` scope. We also need raw event lineage so future custom reports can mine historical data without re-ingesting external providers.

## Decision Drivers

- **Self-contained OSS core:** Keep storage inside PostgreSQL (`libs/difflab-db`) with zero extra always-on OLAP databases, honoring [ADR 0001](../0001-self-contained-web-vs-composable-containers/ADR.md).
- **Unified topnav scoping:** Slice every metric by `organization`, `workspace`, `git_remote` (repo), and `user`, matching `AppShell` navigation and [ADR 0002](../0002-org-team-workspace-taxonomy/ADR.md) / [ADR 0003](../0003-namespaces-object-storage-and-sync/ADR.md).
- **Full history to org creation:** Query weekly, monthly, and yearly reports as far back as `organizations.created_at`, including historical forge and issue-tracker backfill.
- **Per-flow and overall visibility:** Track `autospec`, `autoreview`, `automerge`, and generic flow funnels (runs, executions, review cycles, auto-run share, defects/follow-up work, spend, tokens, duration, human effort saved) alongside overall PR, LOC, bug, defect-rate, spend, and labor-saved trends.
- **Future report mining:** Preserve granular fact rows alongside fast rollups so new report definitions can be backfilled from stored history.

## Considered Options

### Option A: Normalized PostgreSQL fact tables + incremental weekly/monthly rollups + webhook/CLI ingestion

#### Pros

- Uses existing PostgreSQL + Kysely (`libs/difflab-db`) and org-scoped tenancy with zero extra services in OSS or self-hosted deployments.
- Preserves granular `flow_runs`, `pull_request_facts`, `issue_facts`, and `defect_links` back to `organizations.created_at`, enabling future custom reports and drill-downs.
- Serves fast dashboard queries across any `(org, workspace, repo, user)` scope and `week / month / year` range from indexed rollup tables.
- Reuses [ADR 0005](../0005-inbound-webhooks-linear-and-github/ADR.md) webhooks for PR, review, merge, and bug events plus CLI/sandbox telemetry reporting at flow completion.

#### Cons

- Requires maintaining incremental rollup refresh logic and a historical backfill worker for newly connected repositories and trackers.
- Defect attribution and human-effort-saved estimates need versioned heuristics so historical reports remain explainable.
- Very large enterprise orgs may later need PostgreSQL table partitioning or an optional warehouse export adapter.

### Option B: Dedicated OLAP store (ClickHouse, TimescaleDB, or Tinybird) alongside PostgreSQL

#### Pros

- Native columnar compression and fast ad-hoc scans over high-volume event streams without application-maintained rollups.

#### Cons

- Violates [ADR 0001](../0001-self-contained-web-vs-composable-containers/ADR.md) by adding a second database engine to OSS, local dev, and self-hosted setups.
- Splits tenancy, RLS, and relational joins (`workspaces`, `git_remotes`, `users`, `sandbox_sessions`) across two stores.

### Option C: Live queries against GitHub/GitLab/Linear/Jira APIs + on-demand `FLOW.md` parsing

#### Pros

- Requires no new database tables or ingestion pipeline.

#### Cons

- Hits external API rate limits immediately when aggregating multi-year history across org/workspace/repo/user scopes.
- Cannot reliably join LLM token/cost telemetry with PR review cycles, LOC, and downstream defects, and loses history if artifacts are pruned.

## Decision Outcome

Chosen option: **Option A**, because it delivers fast multi-scope historical dashboards and retains raw fact lineage for future report mining without introducing any new infrastructure dependency to `difflab-web`.

### 1. Ingestion, attribution, and rollup pipeline

```mermaid
flowchart TD
  CLI["Local & Sandbox Flows (ADR 0004)"] -->|"difflab sync (POST /api/workspaces/{key}/sync/commit)"| Ingest["difflab-web Metrics Ingest"]
  Webhooks["GitHub / GitLab / Linear / Jira Webhooks (ADR 0005)"] -->|"PR, review, merge, bug events"| Ingest
  Backfill["Historical Backfill Job (back to organizations.created_at)"] -->|"Paginated forge & tracker sync"| Ingest
  Ingest --> Facts["Raw Fact Tables (flow_runs, pull_request_facts, issue_facts, defect_links)"]
  Facts --> Attr["Attribution Engine (defect links)"]
  Attr --> Rollups["Incremental metrics_rollups (week & month buckets)"]
  Rollups --> API["GET /api/metrics/* (scoped by org, workspace, repo, user + formulaic labor-saved)"]
  Facts -->|"Future custom report mining"| Reports["Ad-hoc / Saved Reports"]
```

### 2. Core data model

```mermaid
erDiagram
  organizations ||--o{ flow_runs : owns
  workspaces ||--o{ flow_runs : scopes_optional
  git_remotes ||--o{ flow_runs : scopes_optional
  users ||--o{ flow_runs : triggered_by
  sandbox_sessions ||--o{ flow_runs : executes_in
  pull_request_facts ||--o{ flow_runs : linked_pr
  organizations ||--o{ pull_request_facts : owns
  organizations ||--o{ issue_facts : owns
  pull_request_facts ||--o{ defect_links : attributed_to
  flow_runs ||--o{ defect_links : attributed_to
  issue_facts ||--o{ defect_links : defect_source

  flow_runs {
    uuid id PK
    uuid organization_id FK
    uuid workspace_id FK "nullable"
    uuid git_remote_id FK "nullable"
    text executor_type "human or bot (ADR 0007)"
    uuid executor_id "users.id or bot_principals.id (ADR 0007)"
    uuid attributed_user_id FK "nullable; human owner via ADR 0007 precedence"
    text external_author_ref "nullable; raw provider:handle when unmapped"
    uuid sandbox_session_id FK "nullable"
    uuid parent_flow_run_id FK "nullable; e.g. autospec -> implement"
    text flow_name "autospec, autoreview, automerge, or custom"
    text flow_rev "nullable; git SHA or content hash of the flow definition"
    text difflab_version "Difflab CLI/web version that executed the flow"
    text status "running, succeeded, failed, cancelled"
    text trigger_source "cli, webhook, schedule"
    text branch_name "nullable; git branch associated with the flow"
    text linked_issue_ref "nullable; external issue key e.g. DIFF-273 or #142"
    uuid pull_request_fact_id FK "nullable"
    uuid issue_fact_id FK "nullable; resolved issue_facts row"
    bigint duration_ms
    bigint tokens_input
    bigint tokens_output
    bigint tokens_cached
    bigint cost_usd_micros "LLM + sandbox compute in micro-USD"
    jsonb metrics_json "flow-specific signals e.g. executed, findingsCount, merged"
    timestamp started_at
    timestamp ended_at
    timestamp synced_at "nullable; local SQLite drain watermark set by difflab sync"
  }

  pull_request_facts {
    uuid id PK
    uuid organization_id FK
    uuid workspace_id FK "nullable"
    uuid git_remote_id FK
    uuid author_user_id FK "nullable"
    text provider "github or gitlab"
    text external_pr_id "unique with (git_remote_id, provider)"
    text branch_name "head branch for joining to flow_runs"
    text state "open, merged, closed"
    integer lines_added
    integer lines_deleted
    integer review_cycles "review rounds before merge or automerge"
    boolean had_autorun "true if any flow ran on PR"
    boolean auto_merged "true when automerge completed merge"
    jsonb flows_applied "list of flow_names that ran on this PR"
    timestamp opened_at
    timestamp merged_at
  }

  issue_facts {
    uuid id PK
    uuid organization_id FK
    uuid workspace_id FK "nullable"
    uuid git_remote_id FK "nullable"
    uuid reporter_user_id FK "nullable"
    text provider "linear, jira, github, or gitlab"
    text external_issue_id
    text kind "bug, followup, or task"
    text status "open, in_progress, resolved, closed"
    timestamp created_at
    timestamp resolved_at
  }

  defect_links {
    uuid id PK
    uuid organization_id FK
    uuid issue_fact_id FK "nullable; bug or follow-up issue"
    uuid followup_pr_fact_id FK "nullable; revert or fix PR"
    uuid source_pr_fact_id FK "nullable; originating PR"
    uuid source_flow_run_id FK "nullable; autospec or automerge run"
    text link_type "caused_by_pr, caused_by_flow, revert_pr, followup_fix"
    text attribution_method "explicit_ref, revert_match, manual"
    timestamp attributed_at
  }

  metrics_rollups {
    uuid id PK
    uuid organization_id FK
    uuid workspace_id FK "nullable; null = org-wide"
    uuid git_remote_id FK "nullable; null = all repos"
    uuid user_id FK "nullable; null = all users"
    text flow_name "nullable; null = overall summary"
    text granularity "week or month"
    date bucket_start "UTC ISO week Monday or 1st of month"
    jsonb counters_json "typed counts, sums, and cycle histograms"
    timestamp refreshed_at
  }
```

### 3. Metric definitions

#### Per-flow metrics (total and by `flow_name`)

| Flow / Group | Metrics | Calculation Source |
| --- | --- | --- |
| **Autospec** | Runs, executed count, execution rate, defects caused, defect rate | `flow_runs` (`flow_name = 'autospec'`), `metrics_json.executed` (linked branch/PR or child run), `defect_links` on the run or its linked PR |
| **Autoreview** | Runs, PRs reviewed, avg duration/cost per review | `flow_runs` (`flow_name = 'autoreview'`) linked via `pull_request_fact_id` / `branch_name` |
| **Automerge** | Runs, auto-merged PRs, defects/follow-up work caused, % of PRs autorun, review cycles to auto-mergeable | `flow_runs` (`flow_name = 'automerge'`, `metrics_json.merged`), `pull_request_facts` (`had_autorun`, `auto_merged`, `review_cycles`), `defect_links` (`caused_by_flow`, `revert_pr`, `followup_fix`) |
| **All flows (total & per-flow)** | Total spend (USD), tokens spent (input/output/cached), time taken (total & p50/p95 duration), estimated human effort saved (hours & USD) | Summed from typed `flow_runs` columns (`cost_usd_micros`, `tokens_*`, `duration_ms`); custom flow metrics live in `metrics_json`; human effort saved is derived formulaically at query time from org baselines + flow outputs |

#### Overall engineering metrics (sliced by `week`, `month`, `year`)

| Metric | Definition | Source |
| --- | --- | --- |
| **PRs** | Count of opened and merged PRs per bucket | `pull_request_facts` (`opened_at`, `merged_at`) |
| **LOC changed** | Sum of `lines_added`, `lines_deleted`, and net LOC on merged PRs | `pull_request_facts` |
| **Bugs tracked** | Count of `issue_facts` where `kind = 'bug'` created/resolved per bucket | `issue_facts` |
| **Defect rate** | `defect_links` count divided by merged PRs (overall) and by executed runs (per flow) | `defect_links` / `pull_request_facts` / `flow_runs` |
| **Total spend** | Sum of `cost_usd_micros` across all flows in scope | `flow_runs` |
| **Total human labor saved** | Formulaic derivation at query time from flow counts, output size (e.g., PR LOC), and org-configured per-flow baselines + hourly rate | Derived from `metrics_rollups` + org estimation config (not stored by runners) |

### 4. Topnav scope slicing and time ranges

- **Scope resolution:** Metrics routes (`/[owner]/metrics` and `/[owner]/[workspace]/metrics`) reuse `AppShell` selectors: `owner` (organization or personal namespace), `workspace` (`workspaces.id`), `repoFilter` (`git_remotes.slug`), and an optional `user` filter (`?user=<userId>` or `bot` for `difflab-io` bot runs). Automated runs executed by the `difflab-io` bot record `actor_kind = 'bot'` and map `attributed_user_id` to the triggering user or PR/issue owner when known, so user-scoped views still reflect automated flows on that user's work.
- **Time slicing:** Every view supports `granularity = week | month | year`. Weekly and monthly queries read `metrics_rollups` directly; yearly views aggregate the 12 monthly buckets per year.
- **Historical floor:** Date pickers allow any range back to `organizations.created_at`. On initial repo or tracker connection, an async backfill job imports historical PRs and bugs back to `organizations.created_at` so overall trends are immediately populated.
- **Formulaic human effort saved:** Estimated human labor saved is **not** emitted by runners or derived from CI minutes. It is computed formulaically at query time from objective facts (completed flow counts by `flow_name` + output signals such as PR LOC) using org-configurable per-flow baselines and an optional hourly rate. Keeping `flow_runs` purely factual (with `difflab_version` and `flow_rev`) means updating org baselines immediately recalculates reports cleanly with no backfill.

### 5. Local-to-remote drain via `difflab sync` (no local Compose required)

Local CLI and MCP flow runs do not require a local Docker Compose stack or a separate metrics daemon. Instead, `flow_runs` lives in `CoreDatabase` (both `$DIFFLAB_HOME/local.sqlite` and cloud PostgreSQL) with a client-generated UUID `id` and a local `synced_at` column, and drains as part of `difflab sync` ([ADR 0003](../0003-namespaces-object-storage-and-sync/ADR.md)):

```mermaid
flowchart LR
  LocalFlow["Local Flow Run (CLI / MCP)"] --> SQLite["local.sqlite flow_runs (synced_at = null)"]
  SQLite -->|"difflab sync -> POST /api/workspaces/{key}/sync/commit"| SyncCommit["difflab-web Sync Commit (artifacts + flow_runs)"]
  SyncCommit -->|"Idempotent upsert on UUID -> update metrics_rollups"| PG["Cloud PostgreSQL"]
  SyncCommit -->|"Return acceptedFlowRunIds -> set synced_at = now()"| SQLite
```

- **Offline-safe, user-scoped outbox:** Every local flow writes one `flow_runs` row to `local.sqlite` with `synced_at = null`. Local-only metrics are **user-scoped by default** (showing only the local developer's runs, spend, tokens, duration, and effort saved in `difflab server`).
- **Explicit cutoff at `difflab sync`:** `difflab sync` is the single boundary between local-only and remote metrics. Unlinked local workspaces stay purely local and user-scoped; when a workspace/repo is synced, `POST /api/workspaces/{key}/sync/commit` carries unsynced `flow_runs` for that target alongside uploaded artifacts. `difflab-web` upserts them idempotently by `id` (recording `actor_kind = 'human'` for local CLI runs or `actor_kind = 'bot'` for `difflab-io` bot sandbox runs, plus `attributed_user_id`), updates `metrics_rollups`, and returns `acceptedFlowRunIds` so the CLI stamps `synced_at`.
- **Single code path for local and remote:** Because `difflab sync` already handles auth, workspace/repo binding, and `difflab migrate` crossover, flow artifacts (`FLOW.md`) and flow metrics land together with zero duplicate scope-resolution logic.
- **Full delivery metrics boundary:** Overall PR, LOC, bug, and defect-rate metrics rely on forge/tracker webhooks and backfill ([ADR 0005](../0005-inbound-webhooks-linear-and-github/ADR.md)), so they require a connected `difflab-web` + PostgreSQL instance (either hosted SaaS or a self-hosted Compose/Postgres deployment).

### Positive Consequences

- Delivers all per-flow and overall engineering metrics across `org / workspace / repo / user` and `week / month / year` with zero new OSS infrastructure.
- Keeps raw fact tables intact back to `organizations.created_at` so future custom reports, cohort comparisons, and CSV/BI exports require only new queries or rollup definitions.
- Links directly to existing [ADR 0004](../0004-workstations-sandboxes-and-remote-flows/ADR.md) `sandbox_sessions` and [ADR 0005](../0005-inbound-webhooks-linear-and-github/ADR.md) `webhook_deliveries` for end-to-end traceability.

### Negative Consequences

- Adds five tables (`flow_runs`, `pull_request_facts`, `issue_facts`, `defect_links`, `metrics_rollups`) and rollup refresh jobs to `libs/difflab-db` and `apps/difflab-web`.
- Requires CLI and remote sandbox runners to emit a structured telemetry payload (`tokens_*`, `cost_usd_micros`, `duration_ms`, linked PR/issue) when a flow finishes.
- Historical backfill for large repositories needs rate-limit-aware pagination and checkpointing.

### Open Unknowns

- Default per-flow baseline formulas for derived human labor saved (e.g., base minutes per flow + LOC factor) and whether orgs configure one blended hourly rate or per-role rates.
- Exact heuristic window and confidence rules for automatic `defect_links` attribution (for example, revert commits within 14 days vs. explicit `Fixes #PR` / issue links) and manual override UX.
- Exact definition of "percentage of PRs autorun" when a PR triggers only `autoreview` vs. full `autospec` -> `autoreview` -> `automerge` (suggest reporting both "any flow autorun %" and per-flow coverage %).

## References

- [ADR 0001: Self-contained `difflab-web` with injected execution adapters](../0001-self-contained-web-vs-composable-containers/ADR.md)
- [ADR 0002: Organization, Team, and Workspace taxonomy](../0002-org-team-workspace-taxonomy/ADR.md)
- [ADR 0003: Unified personal and org namespaces, UUID-scoped object storage, and per-user two-way sync](../0003-namespaces-object-storage-and-sync/ADR.md)
- [ADR 0004: Cloud-agnostic `mise.toml` workstations, declarative `SandboxProvider` backends, and user-selectable mux sessions](../0004-workstations-sandboxes-and-remote-flows/ADR.md)
- [ADR 0005: Inbound webhooks for Linear, Jira, GitHub, and GitLab events](../0005-inbound-webhooks-linear-and-github/ADR.md)
- [ADR 0007: Bot and human attribution model across plans, reviews, flows, and metrics](../0007-bot-and-human-attribution-model/ADR.md)
