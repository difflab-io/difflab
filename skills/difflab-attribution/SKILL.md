---
name: difflab-attribution
description: Score human vs. autonomous contribution for a Difflab flow run and determine flow owner (individual user vs. team) plus per-model usage from session history, prior ticket flows, PLAN.md revisions, REVIEW.md annotations, and Git commits.
compatibility: Called by difflab-flow go before flow_event(kind="finish").
---

# Difflab attribution

Determine the **owner** of a flow run (`user` vs. `team`) and record per-model usage from real evidence rather than fixed per-flow rules. Record the result through `flow_event(kind="finish")` so `executor_type` and `executor_id` stay immutable while `owner_type`, `owner_user_id`, `owner_team_id`, `human_contribution`, `attribution_json`, and `model_usage` reflect actual ownership and spend.

## Ownership rule

- **Executor** is who ran the flow: a person (`human`) for manual CLI runs, or `difflab-bot` (`difflab-io`) / a managed cloud agent (`bot`) for event-driven remote or local-sandbox runs.
- **Owner** is always either an **individual (`user`)** or the **team (`team`)** that owns the flow. Models and harnesses are never owners.
  - Set `ownerType: "user"` (and `ownerUserId`) when a person drove architecture/planning (`PLAN.md`), copiloted the session, or steered review (`REVIEW.md` / iterative turns).
  - Set `ownerType: "team"` (and `ownerTeamId`, with `ownerUserId: null`) when the flow was autonomously launched with no human in the loop.

## Procedure

1. Gather evidence for the current flow run, branch, and `external_issue_ref`:
   - Count human prompts, edits, and steering turns in the active session.
   - Check linked `.difflab/plans/*/PLAN.md` files (including `revisions/*.md` count and annotations) and `.difflab/reviews/*/REVIEW.md` files.
   - Inspect prior `.difflab/flows/` runs on the same branch or issue and Git commits on the branch (`Author` and manual edits).
2. Classify `humanContribution` and `ownerType`:
   - `autonomous`: event-launched or unattended flow with zero human-authored `PLAN.md`, zero copiloting, and zero human review steering. Set `ownerType: "team"` and `ownerUserId: null` so it is tracked under Team-owned (autonomous) flows and excluded from individual `mine` views.
   - `light_steering`: bot drove execution with minimal gate approval or one clarifying reply. Use `ownerType: "team"` on event-driven runs unless the human authored the driving plan or steered review; use `ownerType: "user"` on manually launched human sessions.
   - `co_authored`: meaningful split between human and agent (human authored a thorough `PLAN.md` with revisions, copiloted the session, or steered `REVIEW.md`). Set `ownerType: "user"` and `ownerUserId`.
   - `human_led`: human drove most of the design and code with manual commits or heavy edits. Set `ownerType: "user"` and `ownerUserId`.
3. Build `attributionJson`:
   - `contributors`: array of `{ type: "human" | "bot", userId?, principalId?, model?, harness?, roles: [...], share: 0..1 }` summing to `1.0`. On non-human contributor entries, include the specific `model` and `harness` used alongside `principalId`.
   - `evidence`: concise references (for example, `plan:261208-flow-metrics/PLAN.md`, `revisions:9`, `ticket:DIFF-273`, `session:4_human_turns`).
4. Build `modelUsage` (when token/model data is known):
   - Array of `{ harness?, model, tokensInput, tokensOutput, tokensCached, costUsdMicros, calls }` with one entry per `(harness, model)` used during the flow run (multi-model flows emit multiple entries).
5. Pass `ownerType`, `ownerUserId`, `ownerTeamId`, `humanContribution`, `attributionJson`, `modelUsage`, and `metricsJson` into `flow_event(kind="finish")`. Never fabricate evidence or mutate `executor_type` / `executor_id`.
