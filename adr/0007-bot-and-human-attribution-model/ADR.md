# Bot and human attribution model

- Status: proposed
- Deciders: Difflab maintainers
- Date: 2026-12-08

## Context and Problem Statement

Difflab runs work through humans, local agents invoked by a human, and autonomous organization bots such as the `difflab-io` bot. Today, `users` models only humans (`email` and `username`), and automated attribution remains open ([ADR 0005](../0005-inbound-webhooks-linear-and-github/ADR.md), [PRD 0001](../../prd/0001-core-concepts/README.md)). Prior tools like LGTM model non-human agents only for code reviews.

Static per-flow attribution rules break down in practice. For example, `autospec` running autonomously from a one-line ticket differs from `autospec` executing a human-authored `PLAN.md` with heavy review steering. We need one simple principal model plus an evidence-based `difflab-attribution` skill that `difflab-flow` `go` invokes to attribute work based on how much effort a person actually put in.

## Decision Drivers

- Never let bots impersonate human credentials, sessions, or audit trails.
- Separate three orthogonal dimensions: objective execution principal (`executor_type`, `executor_id`), attributed flow ownership (`owner_type`: `user` vs. `team`), and per-model/harness execution telemetry (`flow_run_model_usage`).
- Keep models and harnesses strictly out of ownership: a flow is always owned by either the person who planned/copiloted/steered it (`user`) or the team that owns the flow when autonomously launched (`team`).
- Compute human attribution from real evidence (session history, linked `PLAN.md` / `REVIEW.md` artifacts, prior flows on the ticket, and Git commits) instead of brittle per-flow lookup tables.
- Maintain canonical catalogs of managed agents (`difflab-bot` / `difflab-io`, `grok-build`, `claude-code`, `antigravity` / `jules`, `codex`, `cursor`, `copilot`, `devin`) and coding harnesses (`agy`, `claude-code`, `codex`, `cursor`, `opencode`, `pi`, `gemini-cli`, `grok-build`, `copilot`, `aider`, `windsurf`) so multi-harness metrics stay consistent.
- Use one contract across plans, reviews, flows, artifact sync ([ADR 0003](../0003-namespaces-object-storage-and-sync/ADR.md)), sandboxes ([ADR 0004](../0004-workstations-sandboxes-and-remote-flows/ADR.md)), webhooks ([ADR 0005](../0005-inbound-webhooks-linear-and-github/ADR.md)), and metrics ([ADR 0006](../0006-flow-and-engineering-metrics/ADR.md)).
- Keep local offline mode user-scoped by default with zero bot setup.

## Considered Options

### Option A: `bot_principals` + `user_external_identities` + `difflab-attribution` skill called by `difflab-flow` `go`

```mermaid
flowchart LR
  Go["difflab-flow go (end of run)"] --> Skill["difflab-attribution skill"]
  Evidence["Session + prior ticket flows + PLAN.md / REVIEW.md + Git commits"] --> Skill
  Skill -->|"Difflab MCP"| Record["flow_runs (executor_id + attributed_user_id + human_contribution + attribution_json)"]
```

#### Pros

- Replaces complex per-flow precedence tables with one reusable `difflab-attribution` skill called at the end of every flow.
- Measures real human contribution (for example, zero-plan autonomous `autospec` vs. human-specced `PLAN.md` + steering) from session history and prior ticket artifacts.
- Keeps `executor_type` (`human` | `bot`) and `executor_id` objective and tamper-free for credentials, audit trails, and [ADR 0003](../0003-namespaces-object-storage-and-sync/ADR.md) artifact sync.
- Feeds accurate human-vs-bot effort splits directly into [ADR 0006](../0006-flow-and-engineering-metrics/ADR.md) metrics.

#### Cons

- Adds one short skill call (`difflab-attribution`) at the end of `difflab-flow` `go`.
- Adds `bot_principals` and `user_external_identities` tables to `libs/difflab-db`.

### Option B: Hardcoded per-flow attribution rules in `difflab-web`

#### Pros

- Runs deterministically in server code without an agent step.

#### Cons

- Cannot tell whether a human wrote a thorough plan, steered ten review turns, or only added a webhook label.
- Requires new server code every time teams add a custom flow or change how a flow runs.

### Option C: Single `user_id` column (bot impersonation or synthetic `users` row)

#### Pros

- Keeps existing `user_id` foreign keys unchanged.

#### Cons

- Impersonation breaks audit trails and risks granting bots human privileges.
- A synthetic bot user drops human ownership across automated chains.

## Decision Outcome

Chosen option: Option A. Objective principal identity (`bot_principals` and `users`) handles security and sync isolation, while the `difflab-attribution` skill mines real session and ticket evidence to attribute human effort accurately across every flow.

### 1. How `difflab-attribution` works inside `difflab-flow` `go`

```mermaid
flowchart TD
  Run["difflab-flow go finishes steps"] --> Call["Invoke difflab-attribution skill"]
  Call --> Mine1["1. Read current session (human prompts, edits, steering turns)"]
  Call --> Mine2["2. Read prior flows & artifacts on external_issue_ref / branch_name (PLAN.md revisions, annotations, REVIEW.md)"]
  Call --> Mine3["3. Read Git commits & ticket/PR metadata (assignee, author)"]
  Mine1 --> Score["Classify human contribution band + contributor shares + evidence refs"]
  Mine2 --> Score
  Mine3 --> Score
  Score --> MCP["Difflab MCP flow_event (kind: finish) -> save attribution_json to local.sqlite"]
  MCP --> Sync["difflab sync -> PostgreSQL MetricsService (ADR 0006)"]
```

### 2. Core data model: Executor, Owner, and Per-Model Usage

![Core data model](./diagrams/core-data-model.png)

Source: [core-data-model.mmd](./diagrams/core-data-model.mmd).

- **Executor (`executor_type`, `executor_id`)**: immutable audit identity of who executed the run. Manual local CLI runs use the human `userId` (`executor_type = 'human'`). Event-launched flows—both remote sandboxes and local-sandbox hosted event-driven flows—use `difflab-bot` (`difflab-io`, `executor_type = 'bot'`) or a managed external agent principal (`kind = 'managed_agent'`, such as `grok-build`, `claude-code`, `antigravity`, `codex`, `cursor`).
- **Owner (`owner_type`, `owner_user_id`, `owner_team_id`)**: determined by `difflab-attribution`. Set to `owner_type = 'user'` (with `owner_user_id`, mirrored to `attributed_user_id`) when a human authored architecture/planning, copiloted the session, or steered review. Set to `owner_type = 'team'` (with `owner_team_id` and `owner_user_id = null`) when autonomously launched with no human in the loop. Models and harnesses are never owners.
- **Per-model & harness usage (`flow_run_model_usage`)**: a single flow run can invoke multiple models and harnesses (for example, `agy` + `gemini-4-neon` alongside `codex` or an `openrouter` Claude Opus consultation). Each `(harness, model)` pair writes its own row (`tokens_input`, `tokens_output`, `tokens_cached`, `cost_usd_micros`, `calls`) linked to `flow_runs.id`, allowing accurate Team-owned vs. Individual-owned slicing further broken down by harness and model.

### 3. Human contribution bands and ownership (output of `difflab-attribution`)

| Band (`human_contribution`) | Default owner (`owner_type`) | Meaning | Example evidence mined by `difflab-attribution` |
| --- | --- | --- | --- |
| `autonomous` | `team` (`owner_team_id`) | Bot performed nearly all work with no human in the loop | Webhook-triggered `autospec` from a brief ticket with zero prior `PLAN.md`, zero human edits, and auto-merge |
| `light_steering` | `team` (event-launched) or `user` (manual) | Agent drove execution with minor human guidance | Human added a short prompt, approved a gate, or made one or two clarifying replies |
| `co_authored` | `user` (`owner_user_id`) | Meaningful split between human and agent | Human authored a detailed `PLAN.md` or PRD before `autospec`, copiloted the session, or iterated heavily on `REVIEW.md` comments |
| `human_led` | `user` (`owner_user_id`) | Human drove most of the design and code | Local session with manual commits or heavy human edits where the agent ran targeted helper steps |

`attribution_json` records the structured breakdown behind the band, attributing non-human shares to the specific `model` and `harness` alongside `principalId`:

```json
{
  "contributors": [
    { "type": "human", "userId": "usr_alice", "roles": ["spec", "review"], "share": 0.45 },
    {
      "type": "bot",
      "principalId": "bot_difflab",
      "harness": "agy",
      "model": "gemini-4-neon",
      "roles": ["code", "test"],
      "share": 0.55
    }
  ],
  "evidence": ["plan:261208-flow-metrics/PLAN.md", "ticket:DIFF-273", "session:3_human_turns"]
}
```

### 4. External identity resolution

```mermaid
flowchart TD
  Ext["External Author (provider, external_user_id, email, handle)"] --> IdMatch{"Match in user_external_identities?"}
  IdMatch -->|"Yes"| Linked["Set attributed_user_id"]
  IdMatch -->|"No"| EmailMatch{"Verified email matches org member users.email?"}
  EmailMatch -->|"Yes"| AutoLink["Create user_external_identities row -> set attributed_user_id"]
  EmailMatch -->|"No"| Fallback["Set attributed_user_id = null, store external_author_ref"]
  Fallback -->|"User links account later"| Backfill["Backfill attributed_user_id in org"]
```

Never auto-link accounts on unverified display names or handles alone.

### 5. Security, sync, and Git boundaries

```mermaid
flowchart LR
  Bot["bot_principals (short-lived org token)"] -->|"difflab sync"| Prefix["orgs/<orgUuid>/.../users/<botPrincipalUuid>/"]
  Bot -->|"git commit"| Git["Author: difflab-io bot + Co-authored-by: human contributor"]
  Prefix --> Index["artifacts table (executor_id + attributed_user_id)"]
```

- Each `bot_principals` record uses its own short-lived org-scoped token and never inherits human credentials or admin roles.
- Bot artifacts sync under `users/<botPrincipalUuid>/` ([ADR 0003](../0003-namespaces-object-storage-and-sync/ADR.md)), while `artifacts` stores `attributed_user_id` for `Mine` and `All` UI filters.
- Overridable attribution: `executor_type` and `executor_id` are immutable audit fields, while `attributed_user_id`, `human_contribution`, and `attribution_json` are overridable (by org admins or authorized reviewers in the future). An override preserves the original `difflab-attribution` output plus `overriddenByUserId`, `overriddenAt`, and `reason` inside `attribution_json`, and applies a matching decrement and increment to `metrics_rollups` ([ADR 0006](../0006-flow-and-engineering-metrics/ADR.md)) in one transaction.

### Positive Consequences

- Simplifies attribution across all flows into one reusable `difflab-attribution` skill with zero per-flow hardcoded precedence matrices.
- Captures real human effort (for example, human-specced `PLAN.md` vs. zero-plan `autospec`), improving defect analysis and labor-saved accuracy in [ADR 0006](../0006-flow-and-engineering-metrics/ADR.md).
- Resolves the open external-actor unknown in [ADR 0005](../0005-inbound-webhooks-linear-and-github/ADR.md).

### Negative Consequences

- Adds a new `difflab-attribution` skill and one final step in `difflab-flow` `go`.
- Adds `bot_principals` and `user_external_identities` migrations to `libs/difflab-db`.

### Open Unknowns

- Exact rubric `difflab-attribution` uses to weigh flexible evidence signals (such as `PLAN.md` revision count, annotation threads, review iterations, session steering turns, and manual commits) consistently across harnesses.
- Future enhancement: backing `difflab-attribution` with a provider-agnostic MCP classification tool (for example, calling a single-pass rubric API such as Gemini Decisions API) for fast, calibrated scoring.
- Which roles beyond org admins (for example, workspace maintainers or the attributed user) can override attribution in v1.
- Whether organizations can create custom team-scoped `bot_principals` in v1 or start with one system `difflab-io` bot per organization.

## References

- [PRD 0001: Core concepts (Agent principal taxonomy)](../../prd/0001-core-concepts/README.md)
- [ADR 0003: Unified personal and org namespaces, UUID-scoped object storage, and per-user two-way sync](../0003-namespaces-object-storage-and-sync/ADR.md)
- [ADR 0004: Cloud-agnostic `mise.toml` workstations, declarative `SandboxProvider` backends, and user-selectable mux sessions](../0004-workstations-sandboxes-and-remote-flows/ADR.md)
- [ADR 0005: Inbound webhooks for Linear, Jira, GitHub, and GitLab events](../0005-inbound-webhooks-linear-and-github/ADR.md)
- [ADR 0006: Flow and engineering metrics in PostgreSQL](../0006-flow-and-engineering-metrics/ADR.md)
