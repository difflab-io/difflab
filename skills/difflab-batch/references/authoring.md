# Batch authoring guide

Read this guide for `batch new` and `batch update`, and invoke [difflab-writing-style](../../difflab-writing-style/SKILL.md). Keep every batch plan auditable by humans, coding agents, and `BatchArtifact` frontmatter and progress rollups.

## `BATCH.md` structure

Preserve the `batch-plan` template YAML frontmatter (`title`, `mode`, `status`, `base_branch`, `artifacts_dir`, `tracker_project`, `branch`, `issue`) and all top-level headings: `Intent`, `Strategic Artifacts`, `Execution Policy`, `Dependency Graph`, `Waves`, `Blockers`, and `References`.

Record the dedicated Wave 0 plan/ADR stack root branch in YAML frontmatter `branch:` (for example `docs/tui-arcade-plan`) for every `plan`, `refactor`, and tracked-doc `review` batch. Every wave uses a level-3 heading `### Wave <N>: <outcome>` (starting at `### Wave 0:` when a plan/ADR root branch exists). Each work item inside a wave uses this exact checklist entry shape:

```markdown
- [ ] `<item-id>` — <PR-sized item title>
  - Status: `pending`
  - Handler: `flow go autospec`
  - Depends on: `plan-and-docs`
  - Handoff: `pr-open`
  - Branch: `<branch-or-none>`
  - Issue: `<issue-or-none>`
  - PR: `<pr-url-or-none>`
  - Objective: <One concise sentence stating the deliverable and acceptance check.>
```

## Work-item rules

- Use unique lowercase hyphenated `<item-id>` values across the whole batch (`^[a-z0-9][a-z0-9._-]*$`).
- Model the dedicated plan/ADR branch/worktree as the root `### Wave 0:` item (`Depends on: none`, `Handoff: pr-open`, `Branch: <plan-branch>`) so every Wave 1 item declares `Depends on: <wave-0-plan-item-id>`, stacks on the plan/ADR branch, and lands after Wave 0 during `batch merge`.
- Size every work item to one coherent pull request or review unit. Split items that mix unrelated modules or exceed safe review size.
- Keep `Depends on` strictly acyclic. Every ID listed in `Depends on` must match an earlier or sibling item ID in `BATCH.md`. Reject circular or undefined dependencies before saving.
- Place independent items in the same wave so `batch go` can run them in parallel up to the user's concurrency limit. Place dependent items in a later wave.

## Valid field values

- `Status`: `pending`, `in_progress`, `in_review`, `completed`, `blocked`, or `skipped`.
- `Handler`: an existing Difflab skill verb such as `batch new`, `flow go autospec`, `flow go autoreview`, `plan new`, `plan go`, `review new`, or `review address`.
- `Handoff`:
  - `pr-open` (default for intra-repo `plan` and `refactor` waves, including Wave 0 -> Wave 1): downstream items start as soon as upstream dependencies reach `in_review` with an open PR, branching from and targeting the upstream PR branch as stacked PRs (landed bottom-up via `batch merge`).
  - `merged` (default for cross-repo/external gates or when explicitly requested): downstream items wait until upstream dependencies merge into `base_branch` with green continuous integration.
  - `local-done`: downstream items can start once upstream local verification finishes without a remote PR.

## Strategic artifacts, sync, and tracker rules

Do not hardcode third-party issue trackers or external doc folders in `BATCH.md` authoring steps. When `on-batch-create` is registered via [difflab-hooks](../../difflab-hooks/SKILL.md), invoke it to resolve custom `artifacts_dir` and tracker targets. When `on-batch-create` is absent (or omits fields), fall back directly to built-in defaults: store strategic documents under `.difflab/batches/YYMMDD-<slug>/docs/` (or `none` when keeping notes inline) with `tracker_project: none` and no remote ticket sync. Draft tracked strategic documents inside the dedicated Wave 0 plan/ADR worktree and record them under `## Strategic Artifacts`. Never write remote tickets before the user approves the wave breakdown and tracker mapping. Keep `BATCH.md` structural edits single-writer in the orchestrator through `batch sync` and `batch update`.
