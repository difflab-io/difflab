# Flow and engineering metrics

- Status: draft
- Owner: Difflab
- Date: 2026-12-08
- Related ADRs: [ADR 0006](../../adr/0006-flow-and-engineering-metrics/ADR.md), [ADR 0007](../../adr/0007-bot-and-human-attribution-model/ADR.md), [ADR 0005](../../adr/0005-inbound-webhooks-linear-and-github/ADR.md), [ADR 0004](../../adr/0004-workstations-sandboxes-and-remote-flows/ADR.md), [ADR 0002](../../adr/0002-org-team-workspace-taxonomy/ADR.md)

## Summary

This PRD extends [PRD 0001](../0001-core-concepts/README.md) with a **Metrics** app inside `difflab-web`. It gives teams a single view of flow automation performance (`autospec`, `autoreview`, `autofix`, `automerge`, `autoblame`, and custom flows) and overall engineering delivery metrics (PRs, LOC changed, bugs tracked, defect rate, per-model token spend, and estimated human labor saved). Every metric slices cleanly by `org / workspace / repo`, by ownership (**Individual-owned** steered work vs. **Team-owned** autonomous flows), by **Harness** and **Model** (backed by per-model usage rows for multi-model flows), and by `week / month / year` back to the organization's creation date.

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

- Provide per-flow funnels and efficiency metrics for `autospec`, `autoreview`, `autofix`, `automerge`, `autoblame`, and custom flows.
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
  Repo --> Filter["Ownership / Harness / Model (?ownerType=user|team, ?mine=true, ?harness=..., ?model=...)"]
  Filter --> View["Metrics View (Analytics | Data) x Slice (All | Workspace | Repo | Flow | Ownership | Harness | Model)"]
```

- Changing **Org**, **Workspace**, or **Repo** in the topnav updates the URL and re-queries `GET /api/metrics` for that exact scope. The topnav centers the two view tabs (**Analytics** and **Data**), while a flush secondary toolbar holds tab-specific controls (`Slice by`, Ownership / Harness / Model filter, a `PeriodPicker` with `All | Year | Quarter | Month` tabs listing periods since the start date, and `W | M | Y` granularity on Analytics; `Search`, `Group by`, `Status`, Ownership / Harness / Model filter, `PeriodPicker`, and CSV export on Data).
- **Ownership vs. Execution vs. Tooling ([ADR 0007](../../adr/0007-bot-and-human-attribution-model/ADR.md)):** Selecting `Individual` (`ownerType=user`) isolates human-steered flows (where a person planned, copiloted, or steered review); selecting `Team (Auto)` (`ownerType=team`) isolates autonomously launched flows with no human in the loop; selecting `Mine` filters to the current user's owned flows. Within any ownership filter, teams can slice charts and spend by **Harness** (only showing harnesses actually used) or **Model** (backed by `flow_run_model_usage` per-model rows so multi-model flows split spend accurately).
- A docked bottom toolbar displays the interactive slice legend on **Analytics** and item/run/spend totals on **Data**.

### Screen 1: Analytics (delivery, quality, work outliers & per-model spend)

The default **Analytics** tab pairs six dense Linear-style time-series charts with embedded KPI headers (**Flows**, **Spend & Tokens**, **Labor Saved**, **Defect Rate**, **PRs Merged**, and **LOC Delta** styled like git diffs). Each chart switches smoothly from continuous spline curves (`All`) to flat-seamed stacked slice bars when sliced by `Workspace`, `Repo`, `Flow`, `Ownership`, `Harness`, or `Model`. Below sit slice-aware **Work-Item Outliers / ROI / Churn** plots, an **Efficiency Quadrant**, a **Model Usage & Spend** panel (single donut chart when unsliced, small-multiples per-slice donuts with a shared model legend when sliced, computed from exact per-model `flow_run_model_usage` rows), and a sortable breakdown table.

![Metrics overview dashboard](./metrics-overview.svg)

### Screen 2: Data (grouped work items & flow chain drill-down)

The **Data** tab groups flow runs by **Issues** (default), **PRs**, **Branches**, or **Runs**, with status filtering (`All`, `Outliers`, `Bugs`, `Failed`), full-text search, inline child-run expansion, and CSV export. Expanding a work item or opening its slide-over **Flow Chain Timeline** drawer displays each run's **Owner** (`Individual` vs. `Team`), **Executor** (`human` vs. `difflab-bot` / managed agent), step progress, exact **per-model & harness usage rows**, external PR/Linear links, and admin attribution override / false-positive defect dismissal (`PATCH /api/metrics/:flowRunId`).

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
