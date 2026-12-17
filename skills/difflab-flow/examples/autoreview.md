# autoreview

## Intent

Review a change with `difflab-review new` and publish remote PR review findings when authorized. Addressing findings is decoupled into the separate `autoaddress` flow so review and address metrics are captured independently.

## Inputs

| Name  | Required | Default | Description                      |
| ----- | -------- | ------- | -------------------------------- |
| input | yes      | —       | Change, branch, or PR to review. |

## Flags

| Flag | Default | Capability | Effect |
| --- | --- | --- | --- |
| --local | false | local | Review locally without publishing remote PR comments. |
| --remote-review | false | remote-review | Ensure draft PR exists via `/pr draft`, run remote `difflab-review new`, and publish inline findings with explicit forge authorization. |
| --commit | false | local-commit | No effect unless a commit-capable step is separately authorized. |

## Steps

### 1. local-review

- Handler: `review new --local`
- When: always
- Unless: `--remote-review`
- Requires: local
- Receives: `{{input}}`
- Produces: `review_path`
- Instructions: Run `difflab-review new --local` on the change and return the verified `REVIEW.md` path without modifying code or publishing remote comments.

### 2. ensure-draft-pr

- Handler: `pr draft`
- When: `--remote-review`
- Unless: `--local`
- Requires: remote-review
- Receives: `{{input}}`
- Produces: `pr_url`
- Instructions: With explicit forge authorization, reuse the open PR or open a draft PR via `/pr draft` for the target branch without merging.

### 3. remote-review

- Handler: `review new`
- When: `--remote-review`
- Unless: `--local`
- Requires: remote-review
- Receives: `{{steps.ensure-draft-pr.pr_url}}`
- Produces: `review_path`
- Instructions: Run `difflab-review new` against the PR and publish grounded inline review findings with explicit forge authorization; do not edit code or merge.

## Contract

`autoreview` only reviews changes and publishes review findings; addressing findings runs in the separate `autoaddress` flow so `flow_runs` metrics remain independent. `--local --remote-review` is contradictory and must be rejected. Merge is never supported by this flow.
