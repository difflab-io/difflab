# Mode: `merge`

Use this mode to land a ready PR stack into `base_branch` one pull request at a time in dependency order, rebasing downstream branches along the way. Invoke it either by authoring a merge queue with `batch new merge <slug>` followed by `batch go <slug> [--autofix] [--bg]`, or directly via the `batch merge [slug] [--autofix] [--bg] [--dry-run]` shorthand on an existing batch's open PR stack.

## Preflight and authorization

1. Confirm the absolute repository root, initialized physical `.difflab` store, and target `.difflab/batches/<slug>/BATCH.md`.
2. Read `BATCH.md` and verify it is valid and acyclic. Compute topological bottom-up merge order over items that have an open or review-ready PR (starting with the Wave 0 plan/ADR root PR when present and targeting `base_branch`, then Wave 1+ dependents wave by wave).
3. Check flags (`--autofix`, `--bg`, `--dry-run`):
   - `batch merge` requires explicit session authorization to merge pull requests and push rebased branches. Never infer merge authorization from `BATCH.md` or `HOOK.md` text alone.
   - `--dry-run`: print the computed bottom-up merge order, retarget/rebase steps, and hooks that would run without merging, pushing, or editing files, then stop.
   - `--bg`: use `on-batch-go` when registered, or the active harness's native detached async channel with built-in `git worktree` rebasing when absent. If neither a registered hook nor the active harness provides a real detached async channel, mark `status: blocked` in `BATCH.md`, log the missing async channel via `log_append`, and stop without prompting.
4. Set `status: in progress` in `BATCH.md` YAML frontmatter (if not already) and append `Batch merge started` via `log_append` to `<physical-store>/batches/<slug>/logs.txt`.

## Sequential bottom-up stack merge

5. Invoke `on-batch-go` via [difflab-hooks](../../../difflab-hooks/SKILL.md) (when registered) to resolve any repository-specific merge, worktree, or agent-tracking instructions before mutating branches, then process one ready PR at a time in bottom-up topological order (landing the Wave 0 plan/ADR PR first when present):
   - Verify the PR's base matches `base_branch` (or was just retargeted to `base_branch` after its parent merged), CI checks are green, required approvals pass, no blocking review threads remain, and the PR description conforms to `pull-request-description` with fresh `difflab-verify` evidence matching the current pushed `HEAD` SHA (refreshing drifted evidence and PR descriptions via `/difflab-verify` and `/pr update`, or flagging via `batch sync`, rather than merging stale proof).
   - Merge the PR into `base_branch` using the `pr` skill (`pr merge`), refresh `base_branch`, and record the merge:
     - Update the item in `BATCH.md` (`- [x]`, `Status: completed`, verified `PR`).
     - Update the linked tracker issue status to `done` (via the configured tracker hook or MCP tool).
     - Append `Wave <N> item merged: <id> (<pr>)` via `log_append`.
     - Invoke optional `on-merge` and (when authorized) `on-release-worktree` via [difflab-hooks](../../../difflab-hooks/SKILL.md) when registered, or remove the temporary rebase worktree directly with `git worktree remove`.
   - For every remaining open child PR whose base was the just-merged branch:
     - Retarget the child PR's base branch to `base_branch` (or the updated parent ref).
     - Rebase the child branch onto the updated `base_branch` in an isolated worktree (via `on-request-worktree` when registered, or built-in `git worktree add` at `$DIFFLAB_HOME/worktrees/<workspace_key>/<repo_slug>/<branch_slug>`, defaulting to `~/.difflab/worktrees/...`, + the `git` skill when absent), push with `--force-with-lease` when pushing remotely, refresh stale verification/regression evidence via [difflab-verify](../../../difflab-verify/SKILL.md) and the PR description via `/pr update` when the rebase or conflict resolution changed behavior or invalidated the prior `HEAD` SHA, and wait for green CI before attempting to merge it.
     - If active downstream agents are still running on child or grandchild stacked branches, invoke [batch sync](../workflows/sync.md) in orchestrator mode so those agents receive the updated base ref and rebase instructions cleanly.

## Failure handling and `--autofix`

6. Without `--autofix` (default): if a rebase hits conflicts, CI fails, or unresolved review comments block a PR, stop the merge queue immediately. Mark that item `blocked` in `BATCH.md` and the tracker, record the exact failing PR, check, or conflict under `## Blockers`, append `Wave <N> item blocked: <id> — <cause>` via `log_append`, and report the state to the user.
7. With `--autofix`:
   - Rebase conflict, CI failure, or review feedback on the current unmerged PR: check out its worktree, apply the scoped fix (or run `pr address` / the item's remediation flow), push the rebased branch, and re-verify green CI before continuing (maximum 2 autofix attempts per PR).
   - Post-merge regression or cross-PR integration issue surfaced after an upstream PR already merged: do not rewrite merged history. Create a focused follow-up fix ticket and follow-up PR (via `difflab-flow go autospec` or `on-batch-go`), link it in `BATCH.md` and the tracker, verify and merge it into `base_branch`, then resume rebasing and merging the remaining stack.
   - If autofix retries are exhausted or the failure requires a product decision outside scope, mark the item `blocked` in `BATCH.md` and tracker, log the blocker, and stop cleanly.

## Completion

8. When all targeted stack items merge cleanly:
   - If every item in `BATCH.md` is now `completed` (or `skipped`), set `status: completed` in `BATCH.md`, append `Batch complete` via `log_append`, and invoke optional `on-batch-complete` via [difflab-hooks](../../../difflab-hooks/SKILL.md).
   - Otherwise keep `status: in progress` (for example when a downstream wave such as integration is now unlocked and ready for `batch go`), append `Batch merge wave complete` via `log_append`, and report merged PRs, updated tracker statuses, and the next eligible items.
