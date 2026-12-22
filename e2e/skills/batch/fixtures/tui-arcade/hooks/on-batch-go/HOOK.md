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

1. For each eligible item in `wave_items` (up to `concurrency`), invoke `on-request-worktree` using the upstream dependency branch as `base_ref` when `handoff: pr-open` so Wave 2 branches stack cleanly on top of Wave 1 inside the test Git repository.
2. Commit each item's scoped module change on its branch and append a local stacked PR record to `.eval-prs/prs.json` with `{ "number": <n>, "itemId": "<id>", "head": "<branch>", "base": "<base_ref>", "status": "open", "title": "..." }` instead of calling live GitHub.
3. Return `launched_items`, `channel_kind: "local-worktree"`, and `inspection_hint: "Inspect stacked branches via git log --graph --all --oneline and .eval-prs/prs.json"`.
