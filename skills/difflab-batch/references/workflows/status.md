# `batch status`

Read-only progress rollup for an existing batch plan. Never edit files, create worktrees, or mutate remote trackers.

1. Resolve the absolute repository root, physical `.difflab` store, and target `.difflab/batches/<slug>/BATCH.md` (or list all active batches under `.difflab/batches/` when no slug is supplied).
2. Read `BATCH.md` and its sibling progress log (if present). Inspect wave-by-wave item statuses (`pending`, `in_progress`, `in_review`, `completed`, `blocked`, `skipped`), dependency barriers, and linked branches, issues, and PR URLs.
3. When read-only forge or git access is available, check live PR state (draft, open, checks passing, merged) for any linked PR URLs without mutating them.
4. Report a concise status summary: batch title, mode, overall status, completed vs total items, currently running items, newly eligible (ready) items, waiting wave barriers, active blockers, and the exact `BATCH.md` and progress log paths.
