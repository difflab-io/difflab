---
name: difflab-attribution
description: Score human vs. bot contribution for a Difflab flow run from session history, prior ticket flows, PLAN.md revisions, REVIEW.md annotations, and Git commits.
compatibility: Called by difflab-flow go before flow_event(kind="finish").
---

# Difflab attribution

Score how much human effort contributed to a flow run from real evidence rather than fixed per-flow rules. Record the result through `flow_event(kind="finish")` so `executor_type` and `executor_id` stay immutable while `attributed_user_id`, `human_contribution`, and `attribution_json` reflect actual human contribution ([ADR 0007](../../adr/0007-bot-and-human-attribution-model/ADR.md)).

## Procedure

1. Gather evidence for the current flow run, branch, and `external_issue_ref`:
   - Count human prompts, edits, and steering turns in the active session.
   - Check linked `.difflab/plans/*/PLAN.md` files (including `revisions/*.md` count and annotations) and `.difflab/reviews/*/REVIEW.md` files.
   - Inspect prior `.difflab/flows/` runs on the same branch or issue and Git commits on the branch (`Author` and manual edits).
2. Classify `human_contribution` into one band:
   - `autonomous`: bot performed nearly all work (for example, webhook `autospec` from a brief ticket with zero prior `PLAN.md` and zero human edits).
   - `light_steering`: bot drove execution with minor human prompts, gate approvals, or one to two clarifying replies.
   - `co_authored`: meaningful split between human and bot (for example, human authored a thorough `PLAN.md` with revisions before `autospec`, or iterated heavily on `REVIEW.md`).
   - `human_led`: human drove most of the design and code with manual commits or heavy edits.
3. Build `attributionJson`:
   - `contributors`: array of `{ type: "human" | "bot", userId?, principalId?, roles: [...], share: 0..1 }` summing to `1.0`.
   - `evidence`: concise references (for example, `plan:261208-flow-metrics/PLAN.md`, `revisions:9`, `ticket:DIFF-273`, `session:4_human_turns`).
4. Pass `humanContribution` and `attributionJson` into `flow_event(kind="finish")`. Never fabricate evidence or mutate `executor_type` / `executor_id`.
