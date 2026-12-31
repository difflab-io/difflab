# `batch sync`

Use `batch sync` to coordinate progress, plan updates, evidence and PR freshness, and stacked PR rebases between delegated ticket worktrees and the orchestrating batch agent. It runs in one of two directions: **worker-to-orchestrator** (from a delegated item worktree) or **orchestrator-to-workers** (from the orchestrator or Wave 0 plan worktree).

## Preflight

1. Confirm the absolute Git repository root, initialized physical `.difflab` store, and target `.difflab/batches/<slug>/BATCH.md` (by supplied slug, current branch match across active batches, or unique active batch; ask when ambiguous).
2. Read `BATCH.md` and validate that required headings exist and the dependency graph is acyclic. If invalid or cyclic, record the error under `## Blockers`, log the failure via `log_append`, and stop without mutating branches.
3. Resolve options (`--item <id>`, `--status <status>`, `--pr <url>`, `--branch <branch>`, `--summary "<text>"`, `--plan-delta "<text>"`, `--rebase`, `--dry-run`) and direction:
   - **Worker mode:** `--item <id>` is supplied or the current worktree branch matches a non-root wave item in `BATCH.md`.
   - **Orchestrator mode:** invoked from the orchestrator or Wave 0 plan worktree without `--item`, or triggered by an incoming worker sync notification.
4. On `--dry-run`, preview the resolved direction, `BATCH.md` updates, stale evidence or PR description flags, affected downstream stacked items, and hook or fallback notifications without writing files, mutating trackers, or rebasing branches, then stop.

## Worker-to-orchestrator notification

5. Gather verified item state from the current worktree: `item_id`, `branch`, `base_ref`, `commit_sha`, `status` (`in_progress`, `in_review`, `completed`, or `blocked`), verified `pr_url` (when open), `evidence_revision`, `pr_template_valid`, concise `summary`, and optional `plan_delta` (any interface, scope, or dependency change that affects the batch plan or stacked children):
   - **PR template and evidence gate:** Before reporting `in_review` or `completed` on an open PR, confirm PR creation and updates were routed through the `/pr` skill (`pr draft` / `pr update`) using `~/.difflab/templates/pull-request-description.md` (`## Intent`, `## Changes`, `## Validation` with `### Verification` and `### Regression Testing` collapsible live excerpts, `## Further Work`, `## References`) — never raw `gh pr create` (including `--draft`, `--fill`, or ad-hoc `--body`) — and confirm linked `phase-*-evidence.md` and `regression-testing.md` reports have `verdict: pass` with `revision:` matching the pushed `commit_sha` (`HEAD`). If review-address fixes or rebases advanced `HEAD`, refresh stale evidence via [difflab-verify](../../../difflab-verify/SKILL.md) and update the PR body via `/pr update` before syncing (or set `pr_template_valid: false` / stale `evidence_revision` so the orchestrator flags it).
6. Append one structured sync line via MCP `log_append` to `<physical-store>/batches/<slug>/logs.txt`:
   - `Sync [<item-id>]: <status> (<branch>, <pr-url-or-commit-sha>) — <summary>` (append `; plan_delta: <plan-delta>` when present, and `; stale_evidence_or_pr` if evidence or PR description still requires refresh).
7. Compute the direct and transitive downstream items in `BATCH.md` that depend on `<item-id>` so the notification identifies potentially stale stacked branches.
8. Notify the orchestrator without mutating `BATCH.md` structure or DAG ordering from inside the worker (keep structural `BATCH.md` edits single-writer in the orchestrator):
   - **When `on-batch-sync` is registered:** invoke `on-batch-sync` via [difflab-hooks](../../../difflab-hooks/SKILL.md) with `direction: "worker-to-orchestrator"` and `workspace_key`, `repo_slug`, `source_root`, `batch_path`, `batch_slug`, `item_id`, `branch`, `base_ref`, `commit_sha`, `status`, `pr_url`, `evidence_revision`, `pr_template_valid`, `summary`, `plan_delta`, and `stale_dependents`.
   - **When `on-batch-sync` is absent (built-in default):** send the structured sync update over the active harness's native subagent or peer messaging channel when running as a delegated worker; otherwise return a concise handoff summary referencing `BATCH.md`, `logs.txt`, and any impacted downstream items so the orchestrator reconciles on the next `batch sync`.

## Orchestrator reconciliation and stacked PR sync

9. Read `BATCH.md`, recent `Sync [...]` entries in `logs.txt`, and (when read-only Git or forge access is available) live branch and PR state (`git fetch origin`, open or merged PR URLs, PR descriptions, and branch `HEAD` SHAs).
10. Reconcile verified item fields in `BATCH.md`:
    - Update each changed item's `Status`, `Branch`, and verified `PR` URL, marking `- [x]` only when the item's completion gate passes.
    - Audit each active or updated PR for **template conformance and evidence freshness**: confirm its PR description conforms to `pull-request-description` (`Intent`, `Changes`, `Validation` with `Verification` + `Regression Testing`, `Further Work`, `References`) and that linked `phase-*-evidence.md` and `regression-testing.md` reports match the branch's pushed `HEAD` SHA (`VerificationArtifact.isStaleForRevision(headSha) === false`). Flag any drifted or non-template PR with `sync_action: refresh-evidence-and-pr` and hold `pr publish`, `batch publish`, or `batch merge` until refreshed.
    - Record actionable blockers under `## Blockers` when any item reports `blocked`, holding dependent downstream waves.
    - Sync linked tracker issue statuses (`in_progress`, `in_review`, `done`, or `blocked`) via the configured tracker hook or MCP tool when authorized.
11. If any worker reported a `plan_delta` (changed interfaces, split scope, or updated dependencies), run [batch update](update.md) to snapshot `revisions/<N>.md` before updating `BATCH.md`, and update strategic docs or ADRs on the dedicated Wave 0 plan branch when required.
12. Walk the `BATCH.md` dependency graph to compute `stale_dependents`: every active (`in_progress` or `in_review`) downstream item whose upstream dependency branch (including the Wave 0 plan/ADR branch) gained new commits, changed base, or merged, plus any open PR flagged for stale evidence or non-template PR body. Record each entry's `item_id`, `branch`, `upstream_branch`, `upstream_sha`, `pr_url`, `plan_delta`, and `sync_action` (`rebase-and-reverify`, `retarget-and-rebase`, `refresh-evidence-and-pr`, or `unlock-wave`).
13. Synchronize stacked PR agents:
    - **When `on-batch-sync` is registered:** invoke `on-batch-sync` via [difflab-hooks](../../../difflab-hooks/SKILL.md) with `direction: "orchestrator-to-workers"`, passing `stale_dependents`, `batch_path`, `batch_slug`, and any `plan_delta`.
    - **When `on-batch-sync` is absent (built-in default):** message live delegated subagents over the active harness's native messaging channel. For idle stacked branches when `--rebase` is passed and authorized, rebase each branch onto `origin/<upstream-branch>` in its isolated worktree via the `git` skill (pushing with `--force-with-lease` only when remote push is authorized), re-verify via [difflab-verify](../../../difflab-verify/SKILL.md), and update the PR body via `/pr update`; otherwise report the exact stale branches, drifted evidence/PRs, and actions needed.
14. Never hardcode tool-specific multiplexer commands (such as `herdr` or `tmux`) inside `batch sync`.
15. Re-evaluate `Handoff` gates (`pr-open`, `merged`, `local-done`) across `BATCH.md`, append `Batch sync reconciled: <updated> updated, <notified> dependents synced, <ready> ready` via `log_append`, and report reconciled items, notified dependents, any stale evidence or PR descriptions flagged, and newly eligible wave items (advancing downstream waves automatically when invoked inside an active `batch go` loop).

Dry run example:

```text
Request: "batch sync tui-arcade --dry-run"
Would read .difflab/batches/261229-tui-arcade/BATCH.md and recent Sync entries in logs.txt.
Would reconcile tui-shell -> in_review (PR #12), check PR template and evidence freshness against HEAD, notify 3 stacked Wave 2 dependents (game-snake, game-2048, game-pong) via on-batch-sync (or built-in fallback), and report newly eligible items.
No files, tracker issues, branches, or worktrees modified.
```
