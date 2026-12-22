# Difflab batch help

Use `difflab-batch` to plan and orchestrate multi-PR or whole-project work in ordered waves.

Examples:

- "Batch new plan tui-arcade" -> invoke `on-batch-create`, optionally draft ADRs or architecture docs, scaffold `.difflab/batches/YYMMDD-tui-arcade/BATCH.md`, and sync approved items to the configured tracker.
- "Batch new review pr-stack" -> build a multi-PR review audit wave plus triage rollup and optional fix wave.
- "Batch new refactor storage-api" -> plan additive prep, parallel consumer migration, and cleanup waves that keep `main` green.
- "Batch new merge pr-stack" -> build a bottom-up merge queue in `BATCH.md` (`mode: merge`) ordered by PR dependencies before running `batch go`.
- "Batch update tui-arcade" -> snapshot `revisions/<N>.md` and revise `BATCH.md` while keeping completed items intact.
- "Batch go tui-arcade --parallel 3" -> invoke `on-batch-go` to execute eligible Wave items up to concurrency 3 while enforcing wave barriers.
- "Batch go tui-arcade --bg" -> verify preference hooks up front, pass `background: true` to `on-batch-go`, authorize scoped commits/pushes/draft PRs/inline review comments (never implicit merge), and return control immediately.
- "Batch merge tui-arcade --autofix" -> merge a ready PR stack bottom-up one PR at a time, retargeting and rebasing downstream PRs along the way, syncing tracker statuses to `done`, and launching follow-up fixes or PRs when `--autofix` encounters conflicts or regressions.
- "Batch status tui-arcade" -> report read-only wave progress, ready items, blockers, and linked PRs.

Safety rules: never overwrite `BATCH.md`, never create remote tickets without approval, never hardcode multiplexer commands inside batch workflows, never merge without explicit `--merge` on `batch go` or the `batch merge` subcommand, and never fake `--bg` execution when no async channel exists.

Dry-run request: show the resolved hooks (`on-batch-create` or `on-batch-go`), intended `BATCH.md` path, and eligible wave items without creating files, tickets, worktrees, or commits.
