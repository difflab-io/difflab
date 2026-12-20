# autoblame

## Intent

Trace a reported bug issue or revert/hotfix PR back to its offending commit, originating PR, and originating Difflab flow run via `difflab-blame`, leaving behind a synced `BLAME.md` artifact and recording the root-cause defect metric.

## Inputs

| Name | Required | Default | Description |
| --- | --- | --- | --- |
| input | yes | — | Bug issue key, revert PR URL, stack trace, or fix commit SHA to trace. |

## Flags

| Flag | Default | Capability | Effect |
| --- | --- | --- | --- |
| --local | false | local | Trace locally and scaffold `BLAME.md` without posting remote issue comments. |
| --remote-comment | false | remote-comment | Permit posting the verified blame summary to the linked issue after explicit approval. |

## Steps

### 1. blame

- Handler: `blame new --local`
- When: always
- Unless: never
- Requires: local
- Receives: `{{input}}`
- Produces: `blame_path`
- Instructions: Invoke `difflab-blame` to inspect the bug report or revert diff, run `git blame` and history trace to map the introducing commit, PR, and prior flow run, scaffold `.difflab/blames/YYMMDD-{issueId}-{shortDesc}/BLAME.md` from the `blame-report` template, and record `{ blamedFlowRunId, blamedPrRef, blamedCommitSha, confidence, blamePath }` via MCP `flow_event(kind="finish")`. Return the verified absolute `BLAME.md` path.

### 2. post-blame-comment

- Handler: `procedure: post blame summary to issue tracker`
- When: `--remote-comment`
- Unless: `--local`
- Requires: remote-comment
- Receives: `{{steps.blame.blame_path}}`
- Produces: `comment_url`
- Instructions: Only after separate explicit tracker authorization, post the verified blame summary (or explicit inconclusive note when confidence is low) from `BLAME.md` back to the linked bug issue.

## Contract

Use this as a canonical flow definition for automated defect attribution. `--local --remote-comment` is contradictory and must be rejected before creating an instance. Never fabricate a blamed commit or flow run when history is inconclusive; record `Confidence: low` and `blamedFlowRunId: null` instead. Org admins can later dismiss or override any false-positive blame via `PATCH /api/metrics/:flowRunId`. No step modifies repository code or merges.
