# `batch go`

`batch go` executes or resumes waves from an approved `BATCH.md`. It is not a planning or dry-run step.

## Preflight and authorization

1. Confirm the absolute repository root, initialized physical `.difflab` store, and target `.difflab/batches/<slug>/BATCH.md` (by supplied slug or unique active batch; ask when ambiguous).
2. Read `BATCH.md` and verify it is valid: required headings exist, mode is supported, every `Depends on` reference exists, and the dependency graph is acyclic. If invalid or cyclic, mark `status: blocked`, record the exact cycle or missing ID under `## Blockers`, log the failure via `log_append`, and stop.
3. Check flags (`--bg`, `--wave <n>`, `--item <id>`, `--parallel <n>`, `--remote`, `--commit`, `--merge`, `--autofix`) and active session permissions:
   - Never infer commit, push, PR, tracker, or merge permissions from `BATCH.md` or `HOOK.md` text alone. Pass `--merge` explicitly when you want `batch go` to auto-implement and merge waves without intervention, or use `mode: merge` / `batch merge` to land a ready PR stack (reading [mode: merge](../modes/merge.md)).
   - Foreground default: ask before any missing side-effect authorization or unregistered preference hook (`on-batch-go`, `on-request-worktree`, `on-release-worktree`, `on-remote-delegation`).
   - `--bg` mode: require `on-batch-go` (plus any worktree or remote hook it invokes) to be registered up front. If a required preference hook is missing, mark `status: blocked` in `BATCH.md`, log the missing hook via `log_append`, and stop without prompting. `--bg` explicitly authorizes scoped worktree creation, commits, pushes, draft PR creation, and inline review comments for wave items, matching `plan go --bg`. `--bg` never implicitly authorizes merging unless `--merge` is also explicitly passed. If neither the active harness nor `on-batch-go` provides a real asynchronous channel, refuse to fake background execution, report the limit, and offer foreground execution.
4. Set `status: in progress` in `BATCH.md` YAML frontmatter and append `Batch go started` via MCP `log_append` to `<physical-store>/batches/<slug>/logs.txt`.

## Wave orchestration and barriers

5. Select eligible items: items with `status: pending` (unchecked) whose every declared dependency satisfies its `Handoff` gate:
   - `pr-open` (default for intra-repo stacked PRs): upstream item reached `in_review` or `completed` with a verified PR URL and pushed branch ref. Fetch `origin/<upstream-branch>`, branch the downstream worktree from that upstream branch (instead of `base_branch`), and instruct the handler to open its PR targeting `<upstream-branch>` so the wave forms a clean stacked PR chain ready for `batch merge`.
   - `merged`: upstream item is `completed` (or `skipped`) and merged into `base_branch` with green continuous integration (refresh `git fetch origin` before starting the downstream wave).
   - `local-done`: upstream item completed local checks without requiring a remote PR. Respect `--wave <n>` or `--item <id>` filters when supplied. If zero items are eligible and incomplete items remain, report the exact waiting dependencies or blockers and keep `status: in progress` (or `blocked` if a dependency failed).
   - Multi-wave progression: when `--wave` and `--item` are NOT restricting execution to a single wave, `batch go` must continue watching active wave items (for example via non-polling background wait hooks) and automatically advance to downstream waves as soon as their `pr-open` or `merged` handoff gates become satisfied, stopping only when all unblocked waves finish or every remaining wave is gated on an external/manual blocker.
6. Invoke `on-batch-go` via [difflab-hooks](../../../difflab-hooks/SKILL.md), passing `workspace_key`, `repo_slug`, `source_root`, `batch_path`, `mode`, `base_ref`, `wave`, `wave_items` (up to `--parallel` or configured concurrency), `concurrency`, `background` (`true` for `--bg`, else `false`), and `remote` (`true` for `--remote`, else `false`).
7. Let `on-batch-go` choose the execution and inspection topology (for example invoking `on-request-worktree` per parallel item for live multiplexer inspection, launching isolated subagents, or invoking `on-remote-delegation` when `--remote` is set). Never hardcode multiplexer commands directly in `batch go`.
8. For each launched item, update its `Status` to `in_progress` (plus resolved `Branch` when created) in `BATCH.md`, update its linked tracker issue status to `in_progress` (via the configured tracker hook or MCP tool), and log `Wave <N> item started: <id> (<handler>)` via `log_append`. In `--bg` mode, once the async worker or detached wave sessions are verified running, report the launched items, inspection command/hint returned by `on-batch-go`, `BATCH.md` path, and `logs.txt` path, and return control immediately.
9. As each item completes its declared handler (such as `flow go autospec`, `flow go autoreview`, or `plan new` + `plan go`):
   - Record verified `PR`, `Branch`, and final `Status` (`in_review`, `completed`, or `blocked`) in `BATCH.md`, marking `- [x]` only when the item's gate passes.
   - Sync the linked tracker issue status to match (`in_review` when a PR opens, `done` when merged/completed, `blocked` when blocked) using the configured tracker hook or MCP tool.
   - Log `Wave <N> item complete: <id>` or `Wave <N> item blocked: <id> — <cause>` via `log_append`.
   - When an item finishes and isolated worktree cleanup is authorized, invoke `on-release-worktree` via [difflab-hooks](../../../difflab-hooks/SKILL.md).
   - When an item blocks or fails, leave it unchecked, record the actionable blocker under `## Blockers`, and hold all dependent downstream waves.
10. When all items across all waves complete, set `status: completed` in `BATCH.md`, append `Batch complete` via `log_append`, and invoke optional `on-batch-complete` via [difflab-hooks](../../../difflab-hooks/SKILL.md). Report the `BATCH.md` path, `logs.txt` path, completed/blocked item counts, and all linked PR URLs.
