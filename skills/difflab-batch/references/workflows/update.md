# `batch update`

Use this workflow only for an existing `BATCH.md` and supplied revision feedback.

1. Confirm the absolute repository root and initialized `.difflab` store. Select the target batch deterministically by supplied slug or unique active batch; ask when ambiguous. If feedback is missing, ask what must change and stop.
2. Verify `.difflab/batches/<slug>/BATCH.md` exists and is readable. Inspect numbered `revisions/*.md` files under `<physical-store>/batches/<slug>/revisions/` and pick `N` equal to one greater than the highest existing number (or `1` if none). Create `revisions/<N>.md` exclusively, copying the current `BATCH.md` verbatim and appending `## Feedback` plus the supplied feedback. If snapshot creation fails, stop without editing `BATCH.md`.
3. Read [the batch authoring guide](../authoring.md) and the batch's mode guide (`../modes/<mode>.md`). Apply the feedback to `BATCH.md`, preserving completed item checkboxes, verified PR URLs, ticket keys, Wave 0 plan branch metadata, and headings unless the feedback explicitly changes them. When strategic docs or ADRs also change, edit them in the dedicated Wave 0 plan/ADR worktree (`branch:` in `BATCH.md`) rather than on `base_branch`.
4. Re-check the dependency graph for missing IDs and cycles before saving. Never leave a circular dependency in `BATCH.md`.
5. Append `Batch updated: revision <N>` via MCP `log_append` to `<physical-store>/batches/<slug>/logs.txt`.
6. If new or renamed work items need issue tracker synchronization and `on-batch-create` defines a tracker target, show the exact delta and ask before making remote tracker writes.
7. If active downstream stacked items (`in_progress` or `in_review`) depend on changed interfaces, updated Wave 0 plan/ADR commits, or revised wave items, invoke [batch sync](sync.md) in orchestrator mode to notify or synchronize those stacked PR agents.
8. Do not start new wave execution during `batch update`. Report both exact paths (`revisions/<N>.md` and `BATCH.md`) plus any synchronized dependents.
