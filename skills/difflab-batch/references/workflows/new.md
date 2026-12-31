# `batch new`

1. Confirm the absolute Git repository root, active `base_branch`, and initialized `.difflab` store (`difflab init`). Resolve mode (`plan`, `review`, `refactor`, or `merge`) and a safe lowercase hyphenated slug `YYMMDD-<slug>` from the request. Ask if mode or objective is unclear. Never overwrite an existing `BATCH.md` (offer `batch update` instead).
2. Read the matching mode guide (`../modes/<mode>.md`) and [the batch authoring guide](../authoring.md).
3. If `on-batch-create` is registered via [difflab-hooks](../../../difflab-hooks/SKILL.md), invoke it passing `workspace_key`, `repo_slug`, `repo_root`, `batch_slug`, `mode`, `base_branch`, and requested `doc_types` to resolve custom `artifacts_dir` and tracker mapping. If `on-batch-create` is absent, proceed directly with built-in defaults (`artifacts_dir: .difflab/batches/YYMMDD-<slug>/docs` when drafting docs or `none` for inline notes, `tracker_project: none`) — never block `batch new` waiting for a hook.
4. For `plan`, `refactor`, and tracked-doc `review` batches, provision a dedicated Wave 0 plan/ADR branch and isolated worktree rooted on `base_branch` (for example `docs/<slug>-plan` or `feature/<slug>-plan`) so strategic planning never dirties `base_branch` and every implementation wave stacks cleanly on top:
   - Use `on-request-worktree` via [difflab-hooks](../../../difflab-hooks/SKILL.md) when registered, or create the worktree directly via `git worktree add -b <plan-branch> <worktree-path> <base_branch>` at `$DIFFLAB_HOME/worktrees/<workspace_key>/<repo_slug>/<branch_slug>` (defaulting to `~/.difflab/worktrees/...`) plus `difflab init <workspace>` when absent.
   - Draft all requested strategic documents (ADR via [difflab-adr](../../../difflab-adr/SKILL.md), `software-architecture-design`, `ui-component-architecture`, or `product-requirements-document`) inside that dedicated plan/ADR worktree under the resolved `artifacts_dir` (or keep notes inline when the user chooses minimal planning, while still anchoring the stack on `<plan-branch>`).
   - Skip Wave 0 branch provisioning only in `merge` mode (which queues already-open PRs) or purely read-only local `review` batches with no tracked files.
5. Decompose the objective into ordered PR-sized work items grouped into waves according to `../modes/<mode>.md`. For batches with a dedicated plan/ADR branch, model that branch as the root `### Wave 0:` item (`Depends on: none`, `Handoff: pr-open`, `Branch: <plan-branch>`) and make every Wave 1 item declare `Depends on: <wave-0-plan-item-id>` so all implementation waves stack on top of it. Verify every item ID is unique, every `Depends on` reference resolves, and the dependency graph has zero cycles.
6. Scaffold `.difflab/batches/YYMMDD-<slug>/BATCH.md` using MCP `scaffold({name:"batch-plan", cwd:<absolute-root>, path:".difflab/batches/YYMMDD-<slug>", filename:"BATCH.md"})` (or `difflab templates scaffold batch-plan .difflab/batches/YYMMDD-<slug> BATCH.md --cwd <absolute-root>`). Record `<plan-branch>` in YAML frontmatter `branch:` and fill all template sections while leaving every wave checkbox unchecked (`status: draft`).
7. Append `Batch created: <mode> (<N> items across <W> waves, plan branch <plan-branch>)` via MCP `log_append` to `<physical-store>/batches/YYMMDD-<slug>/logs.txt`.
8. Present the wave breakdown (including the Wave 0 plan/ADR branch and any target tracker mapping when configured) to the user. Only when a tracker target is configured and explicitly approved (or when `on-batch-create` targets local files inside an authorized session), execute tracker sync and write back resulting `tracker_project`, ticket keys, and branch names into `BATCH.md`.
9. Do not execute implementation wave items during `batch new`. Report the exact `BATCH.md` path, dedicated plan/ADR branch and worktree path, any created strategic document paths, and any synced tracker artifacts.

Dry run example:

```text
Request: "batch new plan tui-arcade --dry-run"
Would invoke on-batch-create to resolve artifacts_dir and tracker mapping.
Would provision dedicated Wave 0 plan/ADR branch docs/tui-arcade-plan in an isolated worktree off main.
Would scaffold .difflab/batches/261229-tui-arcade/BATCH.md with Wave 0 (plan-and-docs) and stacked Wave 1..3 items.
No documents, tracker items, worktrees, or source edits created.
```
