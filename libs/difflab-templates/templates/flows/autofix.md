# autofix

## Intent

Isolate the root cause of a reported bug via `difflab-rootcause`, plan and implement the smallest scoped fix with a regression test via `difflab-plan`, and open a draft pull request via `pr new` when explicitly authorized.

## Inputs

| Name | Required | Default | Description |
| --- | --- | --- | --- |
| input | yes | — | Bug issue key, failing test or CI link, error log, or defect description. |

## Flags

| Flag | Default | Capability | Effect |
| --- | --- | --- | --- |
| --local | false | local | Keep all changes local and omit opening a pull request. |
| --commit | false | local-commit | Permit a scoped local commit during implementation when explicitly authorized. |
| --open-pr | false | remote-pr | Permit opening a draft PR via `pr new` after separate explicit forge authorization. |

## Steps

### 1. rootcause

- Handler: `rootcause new`
- When: always
- Unless: never
- Requires: local
- Receives: `{{input}}`
- Produces: `rootcause_path`
- Instructions: Invoke `difflab-rootcause` to inspect the bug report and any existing `BLAME.md`, reproduce the failure locally, isolate the root cause, define the smallest safe fix boundary and regression test, and return the verified absolute `.difflab/rootcauses/YYMMDD-{issueId}-{shortDesc}/ROOTCAUSE.md` path.

### 2. draft-fix-plan

- Handler: `plan new`
- When: always
- Unless: never
- Requires: local
- Receives: `{{steps.rootcause.rootcause_path}}`
- Produces: `plan_path`
- Instructions: Read `ROOTCAUSE.md`. If `recommended_scope` in YAML frontmatter (or legacy `Recommended scope` bullet) is `escalate-to-autospec`, stop blocked and recommend `autospec` instead of widening scope. Otherwise invoke `difflab-plan` (`plan new`) to draft the smallest scoped implementation plan for the root-cause fix and focused regression test without unrelated refactoring; return the verified absolute `PLAN.md` path.

### 3. implement-fix

- Handler: `plan go`
- When: always
- Unless: never
- Requires: local
- Receives: `{{steps.draft-fix-plan.plan_path}}`
- Produces: `diff_ref`
- Instructions: Invoke `difflab-plan` (`plan go`) in foreground to implement the minimal fix and regression test and run repository verification tasks without implicit commit, push, or PR; return the verified Git diff or commit reference.

### 4. open-pr

- Handler: `pr new`
- When: `--open-pr`
- Unless: `--local`
- Requires: remote-pr
- Receives: `{{steps.implement-fix.diff_ref}}`
- Produces: `pr_url`
- Instructions: Only after separate explicit forge authorization, invoke `pr new` (draft) using the installed `pull-request-description` template to open a draft pull request referencing the bug issue, `ROOTCAUSE.md`, and `PLAN.md`; never publish or merge.

## Contract

Use this as a canonical flow definition for automated bugfixes, hotfixes, and incident fixes. `--local --open-pr` is contradictory and must be rejected before creating an instance. Keep fixes strictly scoped to the verified minimal fix boundary in `ROOTCAUSE.md`; escalate to `autospec` when the bug requires a broader architectural or schema change. No step provides merge capability.
