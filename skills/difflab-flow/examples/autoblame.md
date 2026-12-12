# autoblame

## Intent

Trace a reported bug issue or revert/hotfix PR back to its offending commit, originating PR, linked issue, and originating Difflab flow run, then record the root-cause defect metric on that originating `(week, month)` bucket.

## Inputs

| Name | Required | Default | Description |
| --- | --- | --- | --- |
| input | yes | — | Bug issue key, revert PR URL, stack trace, or fix commit SHA to trace. |

## Flags

| Flag    | Default | Capability | Effect                                                          |
| ------- | ------- | ---------- | --------------------------------------------------------------- |
| --local | false   | local      | Trace locally without posting remote issue comments or pushing. |

## Steps

### 1. inspect-symptom

- Handler: `procedure: inspect bug or fix diff`
- When: always
- Unless: never
- Requires: local
- Receives: `{{input}}`
- Produces: `symptom_ref` (affected file paths, line ranges, and fix/revert commit SHA if present)
- Instructions: Read the bug report, stack trace, or revert/fix diff. Identify the exact failing files, symbols, and line ranges. Check for an explicit revert trailer or `Fixes #PR` reference first.

### 2. trace-blame

- Handler: `procedure: git blame and history trace`
- When: always
- Unless: never
- Requires: local
- Receives: `{{steps.inspect-symptom.symptom_ref}}`
- Produces: `origin` (offending commit SHA, originating PR reference, linked issue key, and confidence)
- Instructions: Run `git blame` and `git log` on the affected lines to find the commit that introduced the regression. Map that commit to its originating PR (`external_pr_ref`) and linked issue key (`external_issue_ref`).

### 3. record-blame-metrics

- Handler: `procedure: record defect attribution`
- When: always
- Unless: never
- Requires: local
- Receives: `{{steps.trace-blame.origin}}`
- Produces: `blame_result` (blamed flow run ID or PR ref and recorded `flow_event` confirmation)
- Instructions: Match `external_pr_ref`, `branch_name`, or `external_issue_ref` against prior `flow_runs`. Pass `{ blamedFlowRunId, blamedPrRef, blamedCommitSha, confidence }` in `metricsJson` to MCP `flow_event(kind="finish")` so `difflab sync` increments `defects_caused` on the originating `(week, month)` bucket.

## Contract

Never fabricate a blamed commit or flow run when history is inconclusive; record `confidence: "low"` and `blamedFlowRunId: null` instead. Org admins can later dismiss or override any false-positive blame via `PATCH /api/metrics/:flowRunId`.
