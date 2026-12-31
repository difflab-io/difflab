# autospec

## Intent

Create a plan, implement it, and hand off review and addressing to standalone `autoreview` and `autoaddress` flows so each run records separate `flow_runs` metrics.

## Inputs

| Name  | Required | Default | Description     |
| ----- | -------- | ------- | --------------- |
| input | yes      | —       | Feature intent. |

## Flags

| Flag | Default | Capability | Effect |
| --- | --- | --- | --- |
| --local | false | local | Dispatch follow-up `autoreview` locally without forge publication. |
| --commit | false | local-commit | Authorize a scoped local commit only in an explicitly commit-capable procedure; none is selected here. |
| --remote-review | false | remote-review | Dispatch follow-up `autoreview` and `autoaddress` with explicit forge authorization and linked `parent_flow_run_id`. |

## Steps

### 1. draft-plan

- Handler: `plan new`
- When: always
- Unless: never
- Requires: local
- Receives: `{{input}}`
- Produces: `plan_path`
- Instructions: Create an implementation plan for the input; return its verified absolute PLAN.md path. No implementation in this step.

### 2. implement

- Handler: `plan go`
- When: always
- Unless: never
- Requires: local
- Receives: `{{steps.draft-plan.plan_path}}`
- Produces: `diff_ref`
- Instructions: Execute the identified plan in foreground without implicit commit, push or PR; return the verified Git diff or commit reference. Follow plan go checkpoint rules, including live `difflab-verify` evidence (`phase-*-evidence.md` and `regression-testing.md` stamped with the committed HEAD SHA). Whenever PR creation or update is authorized, delegate it to the `/pr` skill (`pr draft` / `pr update`) so it scaffolds and fills `~/.difflab/templates/pull-request-description.md` (`Intent`, `Changes`, `Validation` with `Verification` + `Regression Testing` collapsible live excerpts, `Further Work`, `References`) — never instruct or run raw `gh pr create` (including `--draft`, `--fill`, or ad-hoc `--body`).

### 3. dispatch-autoreview-local

- Handler: `flow dispatch autoreview --local`
- When: always
- Unless: `--remote-review`
- Requires: local
- Receives: `{{steps.implement.diff_ref}}`
- Produces: `review_job_id`
- Instructions: Dispatch the standalone `autoreview` flow (`difflab flow go autoreview --dispatch --target local --parent-flow-run-id <runId>`) so review metrics are captured independently without folding review into `autospec`.

### 4. dispatch-autoreview-remote

- Handler: `flow dispatch autoreview --remote-review`
- When: `--remote-review`
- Unless: `--local`
- Requires: remote-review
- Receives: `{{steps.implement.diff_ref}}`
- Produces: `review_job_id`
- Instructions: Only after separate explicit forge authorization, dispatch standalone `autoreview` (`difflab flow go autoreview --dispatch --parent-flow-run-id <runId>`) so remote review runs as its own flow run.

### 5. dispatch-autoaddress-remote

- Handler: `flow dispatch autoaddress --remote-review`
- When: `--remote-review`
- Unless: `--local`
- Requires: remote-review
- Receives: `{{steps.dispatch-autoreview-remote.review_job_id}}`
- Produces: `address_job_id`
- Instructions: Only after separate explicit forge authorization, dispatch standalone `autoaddress` (`difflab flow go autoaddress --dispatch --parent-flow-run-id <runId>`) to address published review threads and mark the PR ready; never merge.

## Contract

Use this as an example when creating a definition, not as a request to execute. Review and address steps are decoupled into separate `autoreview` and `autoaddress` dispatch handoffs with `parent_flow_run_id` so metrics are tracked independently. `--local --remote-review` is contradictory and must be rejected before creating an instance. `--commit` by itself grants no selected step permission to commit; it does not alter plan go's foreground safety. Any authorized PR opened or updated during `autospec` must follow the `pull-request-description` template and `difflab-verify` standards, keeping evidence reports and PR descriptions synced with the latest pushed HEAD SHA. No step provides merge capability.
