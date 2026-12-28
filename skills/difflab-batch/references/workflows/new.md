# `batch new`

1. Confirm the absolute Git repository root, active `base_branch`, and initialized `.difflab` store (`difflab init`). Resolve mode (`plan`, `review`, `refactor`, or `merge`) and a safe lowercase hyphenated slug `YYMMDD-<slug>` from the request. Ask if mode or objective is unclear. Never overwrite an existing `BATCH.md` (offer `batch update` instead).
2. Read the matching mode guide (`../modes/<mode>.md`) and [the batch authoring guide](../authoring.md).
3. If `on-batch-create` is registered via [difflab-hooks](../../../difflab-hooks/SKILL.md), invoke it passing `workspace_key`, `repo_slug`, `repo_root`, `batch_slug`, `mode`, `base_branch`, and requested `doc_types` to resolve custom `artifacts_dir` and tracker mapping. If `on-batch-create` is absent, proceed directly with built-in defaults (`artifacts_dir: .difflab/batches/YYMMDD-<slug>/docs` when drafting docs or `none` for inline notes, `tracker_project: none`) — never block `batch new` waiting for a hook.
4. Draft any requested strategic documents (ADR via [difflab-adr](../../../difflab-adr/SKILL.md), `software-architecture-design`, `ui-component-architecture`, or `product-requirements-document`) inside the resolved `artifacts_dir`, or keep strategic notes inline when the user chooses minimal planning.
5. Decompose the objective into ordered PR-sized work items grouped into waves according to `../modes/<mode>.md`. Verify every item ID is unique, every `Depends on` reference resolves, and the dependency graph has zero cycles.
6. Scaffold `.difflab/batches/YYMMDD-<slug>/BATCH.md` using MCP `scaffold({name:"batch-plan", cwd:<absolute-root>, path:".difflab/batches/YYMMDD-<slug>", filename:"BATCH.md"})` (or `difflab templates scaffold batch-plan .difflab/batches/YYMMDD-<slug> BATCH.md --cwd <absolute-root>`). Fill all template sections and frontmatter while leaving every wave checkbox unchecked (`status: draft`).
7. Append `Batch created: <mode> (<N> items across <W> waves)` via MCP `log_append` to `<physical-store>/batches/YYMMDD-<slug>/logs.txt`.
8. Present the wave breakdown (and any target tracker mapping when configured) to the user. Only when a tracker target is configured and explicitly approved (or when `on-batch-create` targets local files inside an authorized session), execute tracker sync and write back resulting `tracker_project`, ticket keys, and branch names into `BATCH.md`.
9. Do not execute wave items during `batch new`. Report the exact `BATCH.md` path, any created strategic document paths, and any synced tracker artifacts.

Dry run example:

```text
Request: "batch new plan tui-arcade --dry-run"
Would invoke on-batch-create to resolve artifacts_dir and tracker mapping.
Would scaffold .difflab/batches/261222-tui-arcade/BATCH.md with Wave 1..3 items.
No documents, tracker items, worktrees, or source edits created.
```
