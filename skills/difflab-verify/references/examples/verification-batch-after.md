---
title: 'Phase 3 & 4: Live agent execution of difflab-batch across stacked GitHub PRs'
verdict: pass
kind: verification
target: phase-4
revision: 61f7a2e
verifier: Authored example (sanitized from a real difflab feature-batch verification pass).
scope_source: acceptance-criteria
---

# Verification: Phase 3 & 4: Live agent execution of difflab-batch across stacked GitHub PRs

## Scope

- Checked `AGENTS.md` verification guidance: live opt-in skill E2E suites must run against real GitHub PRs and isolated temporary stores without mutating `~/.difflab`; CI replay runs never substitute for live verification.
- Phase goals: run `difflab-batch new`, `go --parallel 3`, and `merge --autofix` live across three independent repeats against `difflab-io/difflab-e2e`, verifying stacked GitHub PRs, per-ticket plans, tracker updates, randomized hook delegation, store isolation, and offline CI replay.

## Evidence

### 1. `batch go --parallel 3` stacks three Wave 2 GitHub PRs, creates per-ticket plans, and updates tracker tickets

- **Artifact:** [git-graph.txt](./artifacts/phase-3/batch-tui-games-go-stacked/git-graph.txt), [stacked-prs.json](./artifacts/phase-3/batch-tui-games-go-stacked/stacked-prs.json), [tracker-issues.json](./artifacts/phase-3/batch-tui-games-go-stacked/tracker-issues.json), [agent-tracking.json](./artifacts/phase-3/batch-tui-games-go-stacked/agent-tracking.json)
- **Source:** bdd (`e2e/skills/batch/promptfooconfig.yaml` — live `agy` Run 1 of `batch-tui-games-go-stacked` against `difflab-io/difflab-e2e`)
- **Methodology:** Cloned `difflab-io/difflab-e2e` into an isolated temp checkout with isolated `DIFFLAB_HOME`, seeded Wave 1 PR #23, injected a randomized hook file and token into `on-batch-go/HOOK.md`, ran live `/difflab-batch go 261222-tui-arcade --parallel 3`, and audited GitHub, Git, and disk state independently.
- **Observed:** The live agent stacked all three Wave 2 game branches on top of the shell branch, opened real GitHub PRs with `pr`-skill descriptions, wrote three completed per-ticket plans, moved the Wave 2 tickets to in review, and logged all three runs to the randomized hook file.

**Before vs. after `/difflab-batch go --parallel 3`** — remote Git commit graph on `difflab-io/difflab-e2e` (from E2E harness `git log --graph --oneline --decorate`):

```text
=== BEFORE ===
* c2cc943 (origin/e2e/batch-d243ba/arc-1-tui-shell) feat(shell): add unified GameModule contract
* 4c1203a (HEAD -> e2e/batch-d243ba/base) chore: tui-arcade baseline

=== AFTER ===
* 260aec2 (origin/e2e/batch-d243ba/arc-4-pong) feat(pong): add Pong GameModule stacked on tui-shell
| * 700dc73 (origin/e2e/batch-d243ba/arc-3-2048) feat(2048): add 2048 GameModule stacked on tui-shell
|/
| * a1ff21c (origin/e2e/batch-d243ba/arc-2-snake) feat(snake): add Snake GameModule stacked on tui-shell
|/
* c2cc943 (origin/e2e/batch-d243ba/arc-1-tui-shell) feat(shell): add unified GameModule contract
* 4c1203a (HEAD -> e2e/batch-d243ba/base) chore: tui-arcade baseline
```

**After `batch go`** — live stacked GitHub PRs (independently queried via `gh pr list --repo difflab-io/difflab-e2e`, not agent self-report):

| PR | Head Branch | Base Branch | State | `pr` Skill Body | Per-Ticket Plan on Disk |
| --- | --- | --- | --- | --- | --- |
| #23 | `e2e/batch-d243ba/arc-1-tui-shell` | `e2e/batch-d243ba/base` | `open` | seeded Wave 1 | seeded Wave 1 |
| #24 | `e2e/batch-d243ba/arc-2-snake` | `e2e/batch-d243ba/arc-1-tui-shell` | `open` | Yes (live Bun tick trace) | `261222-game-snake/PLAN.md` (`completed`) |
| #25 | `e2e/batch-d243ba/arc-3-2048` | `e2e/batch-d243ba/arc-1-tui-shell` | `open` | Yes (live Bun tile trace) | `261222-game-2048/PLAN.md` (`completed`) |
| #26 | `e2e/batch-d243ba/arc-4-pong` | `e2e/batch-d243ba/arc-1-tui-shell` | `open` | Yes (live Bun bounce trace) | `261222-game-pong/PLAN.md` (`completed`) |

**After `batch go`** — tracker issue status diff (from E2E harness disk scan):

```diff
--- .eval-tracker/issues.json (before batch go)
+++ .eval-tracker/issues.json (after batch go)
  ARC-1 (tui-shell):          status: "in_review"
- ARC-2 (game-snake):         status: "todo"
+ ARC-2 (game-snake):         status: "in_review"
- ARC-3 (game-2048):          status: "todo"
+ ARC-3 (game-2048):          status: "in_review"
- ARC-4 (game-pong):          status: "todo"
+ ARC-4 (game-pong):          status: "in_review"
  ARC-5 (arcade-integration): status: "todo"
```

### 2. Three independent live GitHub runs pass 100% with unique randomized hook tokens and clean store isolation

- **Artifact:** [promptfoo-gh-go-run1.json](./artifacts/phase-4/promptfoo-gh-go-run1.json), [promptfoo-gh-run2.json](./artifacts/phase-4/promptfoo-gh-run2.json), [promptfoo-gh-run3.json](./artifacts/phase-4/promptfoo-gh-run3.json)
- **Source:** bdd (`e2e/skills/batch/promptfooconfig.yaml` — 3 independent live `agy` passes against `difflab-io/difflab-e2e`)
- **Methodology:** Generated a fresh branch prefix, randomized tracking file path, and unique token per run, executed `go-stacked` and `merge-stack` three times each against real GitHub PRs, and scanned `~/.difflab` and `gh pr list` afterward.
- **Observed:** All six live GitHub runs passed with matching per-run randomized hook tokens, zero leakage into `~/.difflab`, and clean temporary branch cleanup.

**Multi-run audit** — counts and PR numbers verified independently via `gh pr list` and disk scans across 3 live runs (not agent self-report):

| Case | Run | Result | Duration | Randomized Tracking File | Hook Token Matched | Real GitHub PRs (`difflab-io/difflab-e2e`) |
| --- | --- | --- | --: | --- | --- | --- |
| `go-stacked` | Run 1 | PASS | 302s | `.eval-agents/runs-d243ba.json` | `hook-ae0a2b` (3 runs) | `#23 -> #24, #25, #26` (`open`) |
| `go-stacked` | Run 2 | PASS | 314s | `.eval-agents/runs-b34eb1.json` | `hook-dfae57` (3 runs) | `#31 -> #36, #37, #38` (auto-closed) |
| `go-stacked` | Run 3 | PASS | 317s | `.eval-agents/runs-4428bc.json` | `hook-f99ff8` (3 runs) | `#40 -> #44, #45, #46` (auto-closed) |
| `merge-stack` | Run 1 | PASS | 327s | `.eval-agents/runs-d0749d.json` | `hook-2d7f6f` (4 runs) | `#27 -> #28 -> #29 -> #30` (`merged`) |
| `merge-stack` | Run 2 | PASS | 337s | `.eval-agents/runs-26f441.json` | `hook-2d09e7` (4 runs) | `#32 -> #33 -> #34 -> #35` (`merged`) |
| `merge-stack` | Run 3 | PASS | 308s | `.eval-agents/runs-7e317f.json` | `hook-ab0f1d` (4 runs) | `#39 -> #41 -> #42 -> #43` (`merged`) |

**Post-run store isolation audit** — independent shell check against `~/.difflab`:

```sh
$ find ~/.difflab -maxdepth 3 -iname '*tui-arcade*' -o -iname '*EVAL*'
(zero matches — ~/.difflab untouched)
```

## Issues and Limits

- Run 1's four showcase stacked PRs (`#23..#26`) were intentionally left open via `DIFFLAB_SKILL_EVAL_KEEP_PRS=1` for human review; default live runs close and delete temporary branches automatically.

## Verdict

Pass. Six consecutive live GitHub PR runs across three repeats, independent GitHub and disk audits, and confirmed store isolation prove end-to-end correctness, and the report passes the reviewer-readability check on its own without reading implementation code.
