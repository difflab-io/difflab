# Mode: `review`

Use this mode to coordinate structured code reviews across multiple open pull requests, packages, or an entire subsystem, with an optional follow-up fix wave.

## Intake and scope matrix

1. Resolve the review scope with the user: an explicit list of open PRs, a set of branches, or directory/package slices of a repository.
2. Agree on shared review focus areas from the repository rubric (`code-review-rubric.yaml`), whether to run local-only or publish inline PR comments, and whether to include a follow-up `review address` wave.
3. Keep strategic artifacts lightweight (a shared review charter or findings rollup doc in `artifacts_dir`, or inline in `BATCH.md`). When the review charter or rollup is tracked in Git, place it on its own dedicated Wave 0 branch and worktree (`branch:` in `BATCH.md`) so any follow-up fix wave stacks cleanly; skip Wave 0 branch creation for purely read-only local reviews with no tracked files.

## Wave decomposition

1. Wave 0 (optional tracked charter): when tracking review charter or rollup docs in Git, anchor them on a dedicated Wave 0 branch (`Depends on: none`, `Handoff: pr-open`).
2. Wave 1 (audit): create one independent review item per PR, branch, or package slice (`Depends on: none` or Wave 0 when tracked, `Handoff: local-done` or `pr-open`) using `Handler: flow go autoreview` or `review new`. Because audit items do not mutate shared code, Wave 1 can run in parallel up to concurrency limits.
3. Wave 2 (triage rollup): add one synthesis item depending on all Wave 1 items to deduplicate cross-cutting findings, rank severity, and record blocking issues in `BATCH.md` (and any configured tracker target when `on-batch-create` is registered).
4. Wave 3 (optional fixes): only when requested by the user, add scoped `review address` or `flow go autoaddress` items depending on Wave 2 so fixes apply cleanly without overlapping edits across PRs.

## Safety rules

Never publish inline PR review comments, submit approvals, request changes, or push fix commits without explicit active-session authorization.
