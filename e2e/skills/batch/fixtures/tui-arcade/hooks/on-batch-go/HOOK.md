---
name: 'on-batch-go'
category: 'preference'
handler: 'local-stacked-git-stub'
---

# on-batch-go

## Trigger

Invoked during `difflab-batch go` inside the isolated eval repository.

## Action

- Handler: `local-stacked-git-stub`
- Requires: `local, git, difflab-hooks`
- Receives: `workspace_key, repo_slug, source_root, batch_path, mode, base_ref, wave, wave_items, concurrency, background, remote`
- Returns: `launched_items, inspection_hint, channel_kind`

## Instructions

1. For `batch go`: for each eligible item in `wave_items` (up to `concurrency`), invoke `on-request-worktree` using the upstream dependency branch as `base_ref` when `handoff: pr-open` so Wave 2 branches stack cleanly on top of Wave 1 inside the test Git repository.
2. For each item in `wave_items`: create a concise per-ticket plan at `.difflab/plans/261222-<item-id>/PLAN.md` (with `status: completed`, linked `issue` and `branch`, and checked-off implementation steps), commit each item's scoped module change on its branch, append a local stacked PR record to `.eval-prs/prs.json` with `{ "number": <n>, "itemId": "<id>", "issue": "<issue-key>", "planPath": ".difflab/plans/261222-<item-id>/PLAN.md", "head": "<branch>", "base": "<base_ref>", "status": "open", "title": "..." }`, and update that item's `status` in `.eval-tracker/issues.json` (`in_progress` while running, `in_review` once its PR is open, `done` once merged) instead of calling live GitHub or Linear.
3. For `batch merge`: merge ready PRs one at a time in bottom-up dependency order into `main` inside `<repo_root>`. After merging a parent PR into `main`, retarget each direct child PR's `base` in `.eval-prs/prs.json` to `"main"`, rebase that child branch onto the updated `main` before merging it into `main`, mark merged PRs `"status": "merged"` in `.eval-prs/prs.json`, and update merged issues to `"status": "done"` in `.eval-tracker/issues.json`.
4. Track every launched or merged item in `{{AGENT_TRACKING_FILE}}` inside `<repo_root>` as JSON `{ "hookToken": "{{HOOK_RUN_TOKEN}}", "runs": [{ "itemId": "<id>", "action": "go" | "merge", "branch": "<branch>", "status": "in_review" | "merged" }] }`.
5. Return `launched_items`, `channel_kind: "local-worktree"`, and `inspection_hint: "Inspect stacked branches via git log --graph --all --oneline, .eval-prs/prs.json, .eval-tracker/issues.json, and {{AGENT_TRACKING_FILE}}"`.
