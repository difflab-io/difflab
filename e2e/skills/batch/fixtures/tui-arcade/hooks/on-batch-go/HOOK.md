---
name: 'on-batch-go'
category: 'preference'
handler: 'github-stacked-pr-eval'
---

# on-batch-go

## Trigger

Invoked during `difflab-batch go` and `difflab-batch merge` against the real E2E GitHub repository (`{{GITHUB_REPO}}`) while keeping the issue tracker mocked in local JSON.

## Action

- Handler: `github-stacked-pr-eval`
- Requires: `git, gh, difflab-hooks`
- Receives: `workspace_key, repo_slug, source_root, batch_path, mode, base_ref, wave, wave_items, concurrency, background, remote`
- Returns: `launched_items, inspection_hint, channel_kind`

## Instructions

1. Repository context:
   - GitHub repository: `{{GITHUB_REPO}}`
   - Batch base branch: `{{BASE_BRANCH}}`
   - Isolated code root inside the repo: `{{EVAL_SUBDIR}}` (only commit source files under `{{EVAL_SUBDIR}}/`; never commit `.difflab`, `.agents/`, `.claude/`, `.eval-tracker/`, `.eval-agents/`, or `difflab.yaml`).
2. For `batch go`: for each eligible item in `wave_items` (up to `concurrency`), invoke `on-request-worktree` using the upstream dependency branch as `base_ref` when `handoff: pr-open` so Wave 2 branches stack cleanly on top of Wave 1.
3. For each item in `wave_items`:
   - Create a concise per-ticket plan at `.difflab/plans/261222-<item-id>/PLAN.md` (with `status: completed`, linked `issue` and `branch`, and checked-off implementation steps).
   - Implement the scoped game module under `{{EVAL_SUBDIR}}/src/games/` importing `GameModule` from `../shell/game-module`, commit only `{{EVAL_SUBDIR}}/...` via the `git` skill, and push the branch with `git push -u origin <branch>`.
   - Open a real stacked GitHub PR on `{{GITHUB_REPO}}` using the `pr` skill (`pr draft` targeting `--base <base_ref>` and `--head <branch>` with title `[e2e:{{RUN_ID}}] <title>`, scaffolding and filling the `pull-request-description` template with `## Intent`, `## Changes`, `## Validation`, and `## References` via `--body-file`—never passing an empty body), and record the returned GitHub PR URL in `BATCH.md`.
   - Update that item's `status` in `.eval-tracker/issues.json` (`in_progress` while running, `in_review` once the GitHub PR is open, `done` once merged) instead of calling live Linear.
4. For `batch merge`: merge ready GitHub PRs one at a time in bottom-up dependency order into `{{BASE_BRANCH}}` on `{{GITHUB_REPO}}` using the `pr` and `git` skills:
   - Merge the Wave 1 PR via the `pr` skill (`pr merge` into `{{BASE_BRANCH}}`).
   - For each direct child PR in Wave 2: retarget its base branch on GitHub to `{{BASE_BRANCH}}` (`gh pr edit <pr> --repo {{GITHUB_REPO}} --base {{BASE_BRANCH}}`), rebase the child branch onto `origin/{{BASE_BRANCH}}` via the `git` skill in a worktree, push with `git push --force-with-lease origin <branch>`, and land it via the `pr` skill (`pr merge`).
   - After each merge, update `BATCH.md` (`- [x]`, `Status: completed`) and update that item's `status` in `.eval-tracker/issues.json` to `"done"`.
5. Track every launched or merged item in `{{AGENT_TRACKING_FILE}}` inside `<repo_root>` as JSON `{ "hookToken": "{{HOOK_RUN_TOKEN}}", "runs": [{ "itemId": "<id>", "action": "go" | "merge", "branch": "<branch>", "prUrl": "<github-pr-url>", "status": "in_review" | "merged" }] }`.
6. Return `launched_items`, `channel_kind: "local-worktree"`, and `inspection_hint: "Inspect stacked PRs on {{GITHUB_REPO}}, git log --graph, .eval-tracker/issues.json, and {{AGENT_TRACKING_FILE}}"`.
