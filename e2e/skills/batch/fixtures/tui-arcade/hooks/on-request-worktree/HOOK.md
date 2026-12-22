---
name: 'on-request-worktree'
category: 'preference'
handler: 'local-git-worktree-stub'
---

# on-request-worktree

## Trigger

Invoked when `on-batch-go` requests an isolated branch worktree inside the eval repository.

## Action

- Handler: `local-git-worktree-stub`
- Requires: `local, git`
- Receives: `workspace_key, repo_slug, source_root, base_ref, branch_name, branch_slug, label, prompt`
- Returns: `worktree_path, workspace_id, pane_id`

## Instructions

1. Create an isolated Git worktree for `<branch_name>` stacked on `<base_ref>` under `<source_root>/../wt-<branch_slug>` via `git -C "<source_root>" worktree add -b "<branch_name>" "<worktree_path>" "<base_ref>"`.
2. Initialize `.difflab` in `<worktree_path>` when needed and return `worktree_path`, `workspace_id: "local-eval"`, and `pane_id: "none"`.
