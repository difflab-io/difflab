# autoaddress

## Intent

Address verified review findings with `difflab-review address`, observe CI, and optionally mark the PR ready via `pr publish` without merging.

## Inputs

| Name  | Required | Default | Description                                           |
| ----- | -------- | ------- | ----------------------------------------------------- |
| input | yes      | —       | Review path or PR URL containing findings to address. |

## Flags

| Flag | Default | Capability | Effect |
| --- | --- | --- | --- |
| --local | false | local | Address local `REVIEW.md` findings without pushing or publishing. |
| --remote-review | false | remote-review | Address live PR threads, push scoped fixes, resolve eligible threads, observe CI, and mark the PR ready with explicit forge authorization. |
| --commit | false | local-commit | Permit scoped commits during address steps when explicitly authorized. |

## Steps

### 1. address-local

- Handler: `review address --local`
- When: always
- Unless: `--remote-review`
- Requires: local
- Receives: `{{input}}`
- Produces: `addressed_diff_ref`
- Instructions: Run `difflab-review address --local` for verified findings in the input review and return the verified Git diff reference.

### 2. address-remote

- Handler: `review address`
- When: `--remote-review`
- Unless: `--local`
- Requires: remote-review
- Receives: `{{input}}`
- Produces: `addressed_commit_sha`
- Instructions: Read actual PR review threads, apply verified fixes, run checks, commit and push fixes, refresh any stale plan verification/regression reports (`phase-*-evidence.md`, `regression-testing.md`) via `/difflab-verify` against the new pushed HEAD SHA, update the PR description via `/pr update` (preserving the `pull-request-description` template), reply concisely, and resolve eligible threads with explicit forge authorization. Never merge.

### 3. publish-ready

- Handler: `pr publish`
- When: `--remote-review`
- Unless: `--local`
- Requires: remote-review
- Receives: `{{steps.address-remote.addressed_commit_sha}}`
- Produces: `pr_url`
- Instructions: Observe CI on the exact pushed head SHA, verify the PR description conforms to `pull-request-description` and linked `phase-*-evidence.md` / `regression-testing.md` reports match the pushed HEAD SHA (refreshing any drifted evidence or PR body first), and mark the draft PR ready via `/pr publish` with explicit forge authorization; leave the PR open and never merge.

## Contract

`autoaddress` runs independently of `autoreview` and `autospec` so address runs record separate `flow_runs` metrics. `--local --remote-review` is contradictory and must be rejected. Merge is never supported by this flow.
