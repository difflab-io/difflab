# Flow and engineering metrics

- Status: draft
- Owner: Difflab
- Date: 2026-12-08
- Related ADRs: [ADR 0006](../../adr/0006-flow-and-engineering-metrics/ADR.md), [ADR 0007](../../adr/0007-bot-and-human-attribution-model/ADR.md), [ADR 0005](../../adr/0005-inbound-webhooks-linear-and-github/ADR.md), [ADR 0004](../../adr/0004-workstations-sandboxes-and-remote-flows/ADR.md), [ADR 0002](../../adr/0002-org-team-workspace-taxonomy/ADR.md)

## Summary

This PRD extends [PRD 0001](../0001-core-concepts/README.md) with a **Metrics** app inside `difflab-web`. It gives teams a single view of flow automation performance (`autospec`, `autoreview`, `automerge`, `autoblame`, and custom flows) and overall engineering delivery metrics (PRs, LOC changed, bugs tracked, defect rate, spend, and estimated human labor saved). Every metric slices cleanly by the topnav `org / workspace / repo / user (or bot)` scope and by `week / month / year` as far back as the organization's creation date.

## Problem and Evidence

Teams adopting Difflab flows cannot answer basic questions about automation ROI or safety:

- How often does `autospec` run, how many generated specs actually get executed, and how many of those cause defects?
- How often does `autoreview` run, and how many review cycles does a PR take before it becomes auto-mergeable?
- How often does `automerge` run, what share of PRs autorun, and how often does an auto-merged PR trigger a defect or follow-up fix?
- How much money, how many tokens, and how much wall-clock time do flows consume in total and per flow compared to the human labor saved?
- How are overall PR throughput, LOC changed, bugs tracked, and defect rate trending by week, month, and year since the organization started?

Today, flow runs exist only as individual `FLOW.md` files and sandbox sessions. Answering these questions requires manual spreadsheet work across GitHub/GitLab, Linear/Jira, and LLM billing portals.

## Users and Use Cases

- **Engineering leaders / org admins:** Track org-wide and workspace-level automation ROI (spend vs. estimated human labor saved), defect rates, and PR/LOC trends by week, month, or year back to org creation.
- **Tech leads / repo owners:** Inspect one repository's `autospec` execution rate, `automerge` safety (defects and follow-up work), `% of PRs autorun`, and average review cycles to auto-mergeable.
- **Individual engineers:** Filter to their own user scope (or personal namespace) to see their flow usage, token spend, time saved, and PR outcomes.

## Goals

- Provide per-flow funnels and efficiency metrics for `autospec`, `autoreview`, `automerge`, `autoblame`, and custom flows.
- Provide overall delivery metrics (PRs, LOC changed, bugs tracked, defect rate, total spend, total human labor saved) sliced by `week`, `month`, and `year`.
- Keep every view synchronized with the topnav `org / workspace / repo / user (or bot)` selector so switching scope updates all cards, charts, and tables immediately.
- Support historical reporting back to the organization's creation date and preserve `flow_runs` plus `metrics_rollups` behind a swappable `MetricsStore` for future custom report mining.

## Non-Goals

- Custom SQL / BI query builder in v1 (`flow_runs` and `metrics_rollups` sit behind `MetricsStore` per [ADR 0006](../../adr/0006-flow-and-engineering-metrics/ADR.md) so an OLAP backend or report mining can be layered on later).
- Reverse (`remote -> local`) metrics sync into `local.sqlite` (deferred to a follow-up ADR covering logout purge and multi-account isolation).
- Individual developer performance ranking or stack-ranking dashboards.
- Billing invoice generation or real-time spend hard-caps (covered separately under org billing/limits).

## Proposed Experience

### Navigation and scope model

The **Metrics** app sits in the left icon-only app bar alongside Home, Plans, Reviews, Flows, and Sandboxes. It uses the full content width (no contextual sidebar) and inherits the active topnav scope:

```mermaid
flowchart LR
  Org["Org (/acme)"] --> WS["Workspace (/acme/core-platform)"]
  WS --> Repo["Repo (?repoFilter=acme-difflab-web)"]
  Repo --> User["User / Bot (?user=usr_123 | ?executorType=bot)"]
  User --> View["Metrics View (Overview | Flows | History) x (Week | Month | Year)"]
```

- Changing **Org**, **Workspace**, **Repo**, or **User / Bot** in the topnav updates the URL and re-queries `GET /api/metrics` for that exact slice. User-scoped views include both human-run flows and `difflab-io` bot runs attributed to that user ([ADR 0007](../../adr/0007-bot-and-human-attribution-model/ADR.md)); selecting `Bot` isolates automated bot runs.
- A granularity switch (`Week` | `Month` | `Year`) and a date-range picker sit in the page header. The date picker's earliest selectable date is the organization's `created_at` date, with quick presets (`Last 12 weeks`, `Last 12 months`, `Year to date`, `All time (since org creation)`).

### Screen 1: Overview & delivery trends

The default **Overview** tab shows six headline KPI cards (PRs merged, LOC changed with `+added / -deleted`, Bugs tracked, Defect rate, Total spend with tokens and runs, and Estimated human labor saved in hours and optional USD value). Below the cards sit two primary time-series charts (**PRs merged & defect rate** and **Flow spend vs. estimated labor saved**) followed by a clickable breakdown table (workspaces when at org scope, repositories when at workspace scope, or flows when at repo scope) that narrows the topnav filter on click.

![Metrics overview dashboard](./metrics-overview.svg)

### Screen 2: Flow funnels & per-flow efficiency

The **Flows** tab focuses on automation quality and cost. Three dedicated cards highlight the core built-in flows:

- **Autospec:** Runs → Executed (`%`) → Defects caused (`%`), plus spend, avg duration, and estimated effort saved.
- **Autoreview:** Total runs, PRs reviewed, tokens spent, spend, avg duration, and estimated effort saved.
- **Automerge:** Runs / auto-merged PRs, defects or follow-up work caused (`%`), `% of PRs autorun`, and average review cycles before a PR becomes auto-mergeable.

Below the cards, a sortable **All flows** table compares `autospec`, `autoreview`, `automerge`, `autoblame`, custom flows, and the **Total** row across runs, executed/merged count, defects, tokens, spend (USD), total/average duration, and estimated human effort saved.

![Metrics flows dashboard](./metrics-flows.svg)

### Screen 3: Historical reports (History tab)

The **History** tab provides a period-by-period archive table (one row per week, month, or year back to `organizations.created_at`) showing every overall and per-flow summary column, with one-click CSV export and drill-down links to `flow_runs` (including `autoblame` runs and their external forge/tracker PR and bug links) for any historical period. Org admins can open an attribution drawer on any run to override `attributed_user_id`, `human_contribution`, or dismiss a false-positive `autoblame` defect (`PATCH /api/metrics/:flowRunId`).

![Metrics history archive](./metrics-history.svg)

### Empty, backfill, and error states

- **Initial backfill in progress:** Show a non-blocking banner ("Importing historical PRs and bugs back to `<org created_at>`...") while displaying live flow metrics and already-imported periods.
- **No data in scope/range:** Show a clear empty state explaining which scope filter is active (for example, a repo with no flow runs yet) and a one-click reset to `All repositories` or `All members`.
- **Unlinked tracker:** If no issue tracker (Linear/Jira/GitHub Issues) is connected, show `—` for Bugs tracked and Defect rate with a link to `/<org>/settings/integrations`.
- **Local-only mode:** Offline local mode is **user-scoped by default** and shows the developer's local per-flow metrics (runs, spend, tokens, duration, effort saved) from local SQLite without Docker Compose. `difflab sync` is the clear cutoff: unsynced runs drain into the remote org/workspace under the authenticated user when synced, and overall PR, LOC, and bug metrics appear once connected to a hosted or self-hosted `difflab-web` server.

## Requirements

### Scope-synchronized filtering

Every chart, KPI card, table, and CSV export in the Metrics app must honor the active `(organization, workspace, repo, user)` scope from the topnav and URL query parameters.

**Acceptance:** Selecting a workspace, repository, or member in the topnav updates every metric on the page without leaving the Metrics app, and reloading the URL reproduces the exact same scoped view.

### Per-flow funnel and cost metrics

The Flows tab and API must report, for any selected scope and time range:

- `autospec`: total runs, executed count/rate, defect count/rate.
- `autoreview`: total runs and PRs reviewed.
- `automerge`: total runs, auto-merged count, defects/follow-up count/rate, `% of PRs autorun`, and average/median review cycles before a PR becomes auto-mergeable.
- `autoblame`: blame runs, defects attributed to flows vs. human PRs, and cost/duration.
- All flows (per-flow and total): money spent (USD), tokens spent (input/output/cached), wall-clock time taken (total and average), and estimated human effort saved (hours and optional org-rate USD value).

**Acceptance:** Totals in the All flows table equal the sum of per-flow rows, and clicking a defect count lists the `autoblame` runs or external PR/issue links that produced it (with an admin option to dismiss a false positive).

### Overall engineering metrics with historical slicing

The Overview and History tabs must report PRs, LOC changed (`+added`, `-deleted`, net), bugs tracked, defect rate, total spend, and total human labor saved sliced by `week`, `month`, or `year` back to `organizations.created_at`.

**Acceptance:** Switching between `Week`, `Month`, and `Year` re-buckets the same date range consistently, and selecting `All time` displays every period back to the organization's creation date.

### Transparent human-effort estimation

Estimated human effort saved is computed formulaically from objective counts (completed flow counts and output size such as PR LOC) using org-configured per-flow baselines and an optional blended hourly rate — never from CI runtime. The UI displays the active formula in a tooltip or info drawer, and updating org baselines recalculates displayed estimates cleanly without modifying stored run records.

**Acceptance:** Hovering or clicking the info icon on "Labor saved" explains the exact baseline formula used for the displayed figure, and changing the org hourly rate updates displayed USD estimates immediately.

### Future report extensibility

All v1 views read through `MetricsStore` (`flow_runs` and `metrics_rollups` in PostgreSQL, swappable to an OLAP store at high DAU per [ADR 0006](../../adr/0006-flow-and-engineering-metrics/ADR.md)), and every tabular view supports CSV export for the active scope and range.

**Acceptance:** Exporting CSV from Overview, Flows, or History downloads the exact scoped, time-sliced dataset shown on screen.

## Success Measures

### Adoption and decision utility

- Org admins and tech leads open the Metrics app weekly to review flow spend, defect rate, and labor saved.
- Teams can identify high-defect or high-spend flows within two clicks from the Overview or Flows tab.

### Data completeness and speed

- Historical backfill completes back to `organizations.created_at` for connected repos and trackers without manual intervention.
- Scope switches (`org / workspace / repo / user`) and granularity switches (`week / month / year`) render in under 500ms p95 from pre-aggregated rollups.

## Risks and Dependencies

- **Webhook and backfill coverage ([ADR 0005](../../adr/0005-inbound-webhooks-linear-and-github/ADR.md)):** Overall PR, LOC, review-cycle, and bug metrics depend on connected GitHub/GitLab and Linear/Jira integrations. Mitigation: show partial-data indicators and setup links when an integration is missing.
- **Defect attribution accuracy:** Hybrid attribution (deterministic revert/link check first, `autoblame` flow fallback when unlinked) can have false positives or misses. Mitigation: surface the originating `autoblame` run and external PR/issue link on drill-down and let org admins dismiss or override attribution via `PATCH /api/metrics/:flowRunId` ([ADR 0007](../../adr/0007-bot-and-human-attribution-model/ADR.md)).
- **Estimated human effort skepticism:** Inflated or unexplained labor-saved numbers erode trust. Mitigation: use conservative, org-editable baselines and always display the formula alongside raw hours saved (backed by `flow_rev` on every run).

## Open Questions

- Should the **User** selector in the topnav appear globally across all apps (Plans, Reviews, Flows, Metrics) or only on Metrics and artifact list views?
- What default per-flow baseline minutes and hourly rate should new organizations start with before customizing?
- Should "PRs autorun %" measure PRs touched by _any_ flow (`autospec`, `autoreview`, or `automerge`) as the headline metric with a hover breakdown per flow?

## Rollout

1. **Phase 1 (Data & ingestion):** Land `libs/difflab-db` metrics tables (`flow_runs`, `metrics_rollups` per [ADR 0006](../../adr/0006-flow-and-engineering-metrics/ADR.md)), MCP flow-run tracking, `autoblame` defect tracing, and ADR 0005 webhook ingestion for merged PRs, review cycles, and bugs.
2. **Phase 2 (Metrics UI v1):** Ship the Metrics app (`Overview`, `Flows`, `History` tabs) with topnav `org / workspace / repo / user` slicing, `week / month / year` granularity, and CSV export.
3. **Phase 3 (Historical backfill & custom reports):** Enable automatic historical backfill to `organizations.created_at` on integration setup and layer saved/custom report mining (or an optional `OlapMetricsStore`) on top of `MetricsStore`.
