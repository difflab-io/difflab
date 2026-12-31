# Difflab batch help

Use `difflab-batch` to plan, synchronize, publish, execute, and merge multi-PR or whole-project work in ordered waves.

Examples:

- "Batch new plan tui-arcade" -> optionally invoke `on-batch-create`, provision a dedicated Wave 0 plan/ADR branch and worktree off `base_branch`, draft strategic docs there, scaffold `.difflab/batches/YYMMDD-tui-arcade/BATCH.md` with Wave 0 and stacked Wave 1..N items, and sync approved tracker items when configured.
- "Batch new review pr-stack" -> build a multi-PR review audit wave plus triage rollup and optional fix wave.
- "Batch new refactor storage-api" -> plan a Wave 0 strategy/ADR branch plus additive prep, parallel consumer migration, and cleanup waves that keep `main` green.
- "Batch new merge pr-stack" -> build a bottom-up merge queue in `BATCH.md` (`mode: merge`) ordered by PR dependencies before running `batch go`.
- "Batch update tui-arcade" -> snapshot `revisions/<N>.md`, revise `BATCH.md` (and Wave 0 plan/ADR docs when needed) while keeping completed items intact, and sync impacted stacked dependents.
- "Batch go tui-arcade --parallel 3" -> delegate eligible wave items up to concurrency 3 in isolated worktrees/subagents (instructing workers to report back via `batch sync`) while enforcing wave barriers and stacked `pr-open` progression from Wave 0 upward.
- "Batch go tui-arcade --bg" -> run detached via `on-batch-go` (when registered) or a native async harness channel, authorize scoped commits/pushes/draft PRs/inline review comments (never implicit merge), and return control immediately (blocking if no real async channel exists).
- "Batch sync tui-arcade --item tui-shell --status in_review --pr https://..." -> from a delegated worktree, log the update and notify the orchestrator via `on-batch-sync` (or native messaging / `logs.txt` fallback).
- "Batch sync tui-arcade" -> from the orchestrator worktree, reconcile `BATCH.md` and tracker state, coordinate any `batch update` plan revisions, synchronize stale stacked PR agents, and report newly eligible waves.
- "Batch publish tui-arcade" -> reconcile via `batch sync`, verify template conformance, `HEAD`-SHA evidence freshness, and green CI, and mark all ready draft PRs ready in topological order (skipping non-ready items without merging).
- "Batch merge tui-arcade --autofix" -> merge a ready PR stack bottom-up one PR at a time (Wave 0 plan/ADR PR first, then Wave 1+), retargeting and rebasing downstream PRs along the way, syncing tracker statuses to `done`, and launching follow-up fixes or PRs when `--autofix` encounters conflicts or regressions.
- "Batch status tui-arcade" -> report read-only wave progress, ready items, blockers, and linked PRs.

Safety rules: never overwrite `BATCH.md`, never create remote tickets without approval, never hardcode multiplexer commands inside batch workflows, never merge without explicit `--merge` on `batch go` or the `batch merge` subcommand, and never fake `--bg` execution when no async channel exists.

Dry-run request: show the resolved hooks (`on-batch-create`, `on-batch-go`, or `on-batch-sync`), intended `BATCH.md` path, and eligible wave items or sync notifications without creating files, tickets, worktrees, or commits.
