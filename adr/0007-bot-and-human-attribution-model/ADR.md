# Bot and human attribution model across plans, reviews, flows, and metrics

- **Status:** proposed
- **Deciders:** Difflab maintainers
- **Date:** 2026-12-08

## Context and Problem Statement

Difflab executes work across three kinds of actors: humans running locally, local agents invoked by a human, and autonomous organization bots (such as the `difflab-io` bot triggered by webhooks). Today `users` only models humans (`email`, `username`), and existing designs leave automated attribution open ([ADR 0005](../0005-inbound-webhooks-linear-and-github/ADR.md), [PRD 0001](../../prd/0001-core-concepts/README.md)). Prior art like LGTM introduced non-human agent identities only for code reviews, not across plans, flows, artifact sync, sandboxes, and metrics.

Without one platform-wide attribution model, either bots impersonate humans (breaking audit trails, credentials, and bot-vs-human analytics) or automated runs collapse into one opaque bot user (hiding a developer's automated PRs, reviews, and flows whenever the UI filters by user). We need a single principal and attribution contract across every Difflab surface.

## Decision Drivers

- **Never impersonate humans:** Bots hold their own principal IDs, credentials, permissions, and audit trails rather than borrowing a human's session or token.
- **Preserve human ownership across bot chains:** When `difflab-io` bot runs `autospec` → opens a PR → runs `autoreview` → runs `automerge` for Alice's ticket, user-scoped views (`?user=alice`) must still show that work while clearly marking the executor as the bot.
- **One model across all surfaces:** Generalize beyond code reviews (LGTM) to cover plans, reviews, flows, artifact sync ([ADR 0003](../0003-namespaces-object-storage-and-sync/ADR.md)), sandboxes ([ADR 0004](../0004-workstations-sandboxes-and-remote-flows/ADR.md)), webhooks ([ADR 0005](../0005-inbound-webhooks-linear-and-github/ADR.md)), and metrics ([ADR 0006](../0006-flow-and-engineering-metrics/ADR.md)).
- **Graceful unmapped external authors:** External GitHub, GitLab, Linear, or Jira users who have not yet signed into Difflab must still be recorded cleanly and linked retroactively once they join.
- **Zero-ceremony local mode:** Local offline SQLite flows stay user-scoped by default with no bot setup required.

## Considered Options

### Option A: Dual-axis attribution (`executor` principal + `attributed_user_id` owner) + `bot_principals` + `user_external_identities`

#### Pros

- Separates **who executed the action** (`executor_type`: `human` | `bot`, `executor_id`) from **who owns or requested the work** (`attributed_user_id` + `attribution_source`).
- Supports both filtering by human owner (`?user=alice`, including bot runs on Alice's tickets/PRs) and filtering by executor (`actor=bot` vs. `actor=human`) across every surface.
- Gives `difflab-io` bot (and future custom org/team agents) first-class `bot_principals` UUIDs so [ADR 0003](../0003-namespaces-object-storage-and-sync/ADR.md) artifact sync isolates bot runs cleanly under `users/<botPrincipalUuid>/`.
- Maps external provider accounts (`github`, `gitlab`, `linear`, `jira`) to Difflab users in one `user_external_identities` table while retaining raw `external_author_ref` for unmapped users.

#### Cons

- Adds two small tenancy tables (`bot_principals`, `user_external_identities`) and a shared attribution column group on `flow_runs`, `artifacts`, `sandbox_sessions`, and fact tables.
- Requires defining clear attribution precedence rules across ticket, PR, and CLI triggers.

### Option B: Single `user_id` column (bot impersonates human, or bot is a synthetic `users` row)

#### Pros

- No schema changes to `users` or existing `user_id` foreign keys.

#### Cons

- If bots impersonate humans, audit logs cannot tell human edits from bot actions and bots risk inheriting human privileges.
- If bots are synthetic `users` rows with a single `user_id`, human ownership is lost on automated chains and user-scoped metrics/views miss all bot-executed work.

### Option C: Per-surface attribution (review-only agent identity like LGTM, ad-hoc fields in metrics/webhooks)

#### Pros

- Faster to ship for a single feature in isolation.

#### Cons

- Duplicates external-account resolution across reviews, webhooks, and metrics and breaks end-to-end lineage from ticket → `autospec` → PR → `autoreview` → `automerge` → defect.

## Decision Outcome

Chosen option: **Option A**, because separating the **executor principal** from the **attributed human owner** solves security, auditability, artifact sync isolation, and user-scoped metrics across the entire platform with one consistent contract.

### 1. Dual-axis attribution across an end-to-end flow chain

```mermaid
flowchart LR
  Ticket["Linear / Jira Ticket (assignee: Alice)"] -->|"webhook"| Autospec["autospec (executor: difflab-io bot, owner: Alice)"]
  Autospec -->|"opens PR"| BotPR["Bot PR (author: difflab-io bot, owner: Alice)"]
  BotPR -->|"webhook"| Autoreview["autoreview (executor: difflab-io bot, owner: Alice)"]
  Autoreview -->|"passes checks"| Automerge["automerge (executor: difflab-io bot, owner: Alice)"]
  Automerge -->|"feeds"| Views["UI & Metrics (?user=alice sees chain; actor=bot isolates bot runs)"]
```

Every recorded event or entity carries two orthogonal facts:

- **Executor (`executor_type`, `executor_id`):** The principal that actually performed the action — either a `human` (`users.id`) or a `bot` (`bot_principals.id`, such as the default org `difflab-io` bot or a future custom agent).
- **Attributed human owner (`attributed_user_id`, `attribution_source`, `external_author_ref`):** The human accountable for the work. Nullable when no human owner exists (for example, a scheduled org maintenance flow) or when an external provider user has not yet linked their Difflab account.

### 2. Core data model

```mermaid
erDiagram
  organizations ||--o{ bot_principals : owns
  teams ||--o{ bot_principals : scopes_optional
  users ||--o{ user_external_identities : links
  organizations ||--o{ flow_runs : owns
  bot_principals ||--o{ flow_runs : executes_as_bot
  users ||--o{ flow_runs : executes_or_owns

  bot_principals {
    uuid id PK
    uuid organization_id FK
    uuid team_id FK "nullable; org-wide or team-scoped"
    text slug "e.g. difflab-io, security-reviewer"
    text display_name "e.g. Difflab Bot"
    text kind "system_bot or custom_agent"
    text status "active or disabled"
    timestamp created_at
  }

  user_external_identities {
    uuid id PK
    uuid user_id FK
    text provider "github, gitlab, linear, or jira"
    text external_user_id "stable provider account ID"
    text external_handle "login or username"
    text verified_email "nullable; used for safe auto-linking"
    timestamp linked_at
  }

  flow_runs {
    uuid id PK
    uuid organization_id FK
    text executor_type "human or bot"
    uuid executor_id "users.id when human, bot_principals.id when bot"
    uuid attributed_user_id FK "nullable; human owner"
    text attribution_source "cli_session, ticket_assignee, pr_author, mention_requester, parent_run, or none"
    text external_author_ref "nullable; raw provider:handle when unmapped"
  }
```

### 3. Attribution precedence by trigger

| Trigger / Context | `executor_type` / `executor_id` | `attributed_user_id` Precedence | `attribution_source` |
| --- | --- | --- | --- |
| **Local CLI / MCP flow (`difflab sync`)** | `human` / authenticated `users.id` | Same authenticated `users.id` | `cli_session` |
| **Manual remote flow from Web/CLI** | `human` (or `bot` if delegated) | Authenticated requester `users.id` | `cli_session` |
| **Ticket webhook** (e.g., `autospec` from Linear/Jira/GitHub issue) | `bot` / org `difflab-io` `bot_principals.id` | 1. Ticket assignee (owner) → 2. User who added trigger label or `@difflab` mention → 3. Ticket creator | `ticket_assignee` / `mention_requester` |
| **PR webhook on human PR** (e.g., `autoreview`, `automerge`) | `bot` / org `difflab-io` `bot_principals.id` | PR author | `pr_author` |
| **PR webhook on bot-authored PR** | `bot` / org `difflab-io` `bot_principals.id` | Inherit from parent `flow_runs.attributed_user_id` → linked ticket assignee → `null` | `parent_run` / `ticket_assignee` |
| **Scheduled org flow** (no ticket or PR) | `bot` / org `difflab-io` `bot_principals.id` | `null` (org-level automation) | `none` |

### 4. External identity resolution and retroactive linking

1. **Exact provider ID match:** Look up `(provider, external_user_id)` in `user_external_identities`.
2. **Verified email fallback:** If no link exists and the provider supplies a verified email, match against `users.email` within the same organization's members (`organization_members`) and auto-create the `user_external_identities` row. Never auto-link on unverified display names or handles alone.
3. **Unmapped fallback:** Leave `attributed_user_id = null` and store `external_author_ref` (for example `github:octocat` or `linear:usr_abc`). When that member later connects their external account, a lightweight backfill updates matching `attributed_user_id` rows inside their org.

### 5. Security, Git, and sync boundaries

- **Credentials and permissions:** Each `bot_principals` row authenticates with its own short-lived org-scoped token and never inherits a human's personal credentials or admin role.
- **Artifact sync isolation ([ADR 0003](../0003-namespaces-object-storage-and-sync/ADR.md)):** Bot-executed flows sync artifacts under `orgs/<orgUuid>/workspaces/<wsKey>/repos/<repoSlug>/users/<botPrincipalUuid>/`, preventing collisions with human local checkouts while `artifacts` rows still record `attributed_user_id` for `Mine` and `All` UI filters.
- **Git commits and reviews:** Bot commits use the bot identity as Git `Author` (or `Committer`) and add `Co-authored-by:` / trailer attribution for the human owner where appropriate, keeping Forge audit trails accurate.

### Positive Consequences

- Resolves the open actor-attribution unknown in [ADR 0005](../0005-inbound-webhooks-linear-and-github/ADR.md) and enables clean user + bot slicing in [ADR 0006](../0006-flow-and-engineering-metrics/ADR.md).
- Generalizes LGTM-style agent identity across plans, reviews, flows, sandboxes, and metrics under one schema.
- Keeps local-only mode simple (every local run is `executor_type = 'human'` and user-scoped by default).

### Negative Consequences

- Adds `bot_principals` and `user_external_identities` migrations to `libs/difflab-db` and requires provisioning a default `difflab-io` bot principal per organization.
- Existing tables (`artifacts`, `sandbox_sessions`) will need nullable `executor_type` / `attributed_user_id` migration or view adapters as bot runs roll out.

### Open Unknowns

- Whether orgs can create custom team-scoped `bot_principals` (for example, `security-reviewer` vs. `difflab-io`) in v1 or start with one system `difflab-io` bot per organization.
- Whether user-scoped UI views (`Mine` on Plans/Reviews/Flows and `?user=` on Metrics) include bot-executed work attributed to that user by default with a toggle to hide/isolate bot runs.
- Exact Git commit trailer format when `difflab-io` bot commits on behalf of a ticket owner.

## References

- [PRD 0001: Core concepts (Agent principal taxonomy)](../../prd/0001-core-concepts/README.md)
- [ADR 0003: Unified personal and org namespaces, UUID-scoped object storage, and per-user two-way sync](../0003-namespaces-object-storage-and-sync/ADR.md)
- [ADR 0004: Cloud-agnostic `mise.toml` workstations, declarative `SandboxProvider` backends, and user-selectable mux sessions](../0004-workstations-sandboxes-and-remote-flows/ADR.md)
- [ADR 0005: Inbound webhooks for Linear, Jira, GitHub, and GitLab events](../0005-inbound-webhooks-linear-and-github/ADR.md)
- [ADR 0006: Flow and engineering metrics in PostgreSQL with fact tables, rollups, and scope slicing](../0006-flow-and-engineering-metrics/ADR.md)
