# `batch publish`

Use `batch publish` to mark all ready draft pull requests across a batch (or a selected wave/item) ready for human review in topological order without merging.

## Preflight and authorization

1. Confirm the absolute Git repository root, initialized physical `.difflab` store, and target `.difflab/batches/<slug>/BATCH.md` (by supplied slug or unique active batch; ask when ambiguous).
2. Read `BATCH.md` and validate that required headings exist and the dependency graph is acyclic. If invalid or cyclic, mark `status: blocked`, record the error under `## Blockers`, log the failure via `log_append`, and stop.
3. Check flags (`--wave <n>`, `--item <id>`, `--refresh`, `--dry-run`) and active session permissions:
   - `batch publish` requires explicit active-session authorization to mark draft PRs ready on the forge (and explicit authorization when `--refresh` refreshes stale evidence or updates PR descriptions). Never infer forge publication permission from `BATCH.md` or `HOOK.md` text alone.
   - On `--dry-run`, preview the topological order of ready draft PRs that would be published and every skipped or blocked item with its exact reason without editing files, trackers, or PR state, then stop.

## Reconcile and publish ready draft PRs

4. Run [batch sync](sync.md) in orchestrator mode first to reconcile `BATCH.md`, detect stale stacked bases, and audit each open draft PR's description against `~/.difflab/templates/pull-request-description.md` and its linked evidence reports (`phase-*-evidence.md`, `regression-testing.md`) against the pushed `HEAD` SHA.
5. Walk candidate items in topological order (Wave 0 plan/ADR PR first when present, then Wave 1+, respecting `--wave <n>` or `--item <id>` filters) and classify each item:
   - **Ready to publish:** the item has an open draft PR; every upstream dependency is already merged, ready, or published earlier in this pass; its stacked base is current; CI checks are green; the PR body conforms to `pull-request-description`; and linked `phase-*-evidence.md` and `regression-testing.md` reports have `verdict: pass` matching the pushed `HEAD` SHA (`VerificationArtifact.isStaleForRevision(headSha) === false`).
   - **Drifted evidence or PR body:** if `--refresh` is passed and authorized, refresh stale evidence via [difflab-verify](../../../difflab-verify/SKILL.md) stamped with the pushed `HEAD` SHA and update the PR description via `/pr update` before publishing; otherwise skip that PR and report the exact stale reports or missing template sections.
   - **Not ready (skip without failing independent ready PRs):** skip `pending`, `in_progress`, `blocked`, already-published, or merged items, items with failing CI or stale stacked bases, and child PRs whose upstream draft PR did not pass the gate. Record the exact reason for each skipped item.
6. For each ready draft PR in topological order, delegate publication to `/pr publish` ([pr/publish.md](../../../pr/references/workflows/publish.md)) so it enforces the pre-publish template and freshness gate and changes only the PR's ready state. Never approve, submit pending review comments, push unpushed commits, or merge.
7. After each successful publish, ensure `BATCH.md` records `Status: in_review` and the verified `PR` URL, sync the linked tracker issue status to `in_review` when configured and authorized, and append `Wave <N> item published: <id> (<pr-url>)` via MCP `log_append` to `<physical-store>/batches/<slug>/logs.txt`.
8. Never hardcode tool-specific multiplexer commands inside `batch publish`.
9. Append `Batch publish complete: <published> published, <skipped> skipped` via `log_append`, and report every published PR URL with its verified `HEAD` SHA alongside every skipped or blocked item and exact reason.

Dry run example:

```text
Request: "batch publish tui-arcade --dry-run"
Would run batch sync to reconcile .difflab/batches/261229-tui-arcade/BATCH.md and verify template/evidence freshness.
Would publish ready draft PRs in topological order: plan-and-docs (Wave 0, PR #10), tui-shell (Wave 1, PR #11).
Would skip: game-snake (in_progress), game-2048 (stale evidence for HEAD), arcade-integration (pending).
No files, tracker issues, or PR states modified.
```
