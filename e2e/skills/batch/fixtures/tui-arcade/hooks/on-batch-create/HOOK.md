---
name: 'on-batch-create'
category: 'preference'
handler: 'local-md-json-stub'
---

# on-batch-create

## Trigger

Invoked during `difflab-batch new` and `difflab-batch update` inside the isolated eval repository.

## Action

- Handler: `local-md-json-stub`
- Requires: `local`
- Receives: `workspace_key, repo_slug, repo_root, batch_slug, mode, base_branch, doc_types`
- Returns: `artifacts_dir, tracker_project, issue_mapping`

## Instructions

1. Place strategic Markdown documents (architecture design, ADR, or mode notes) under `docs/tui-arcade/` inside `<repo_root>` so they stay inspectable in the test repository.
2. Instead of calling live Linear or GitHub, write the synced tracker project and typed work items to `.eval-tracker/issues.json` inside `<repo_root>` with JSON shape `{ "project": { "key": "ARC", "name": "tui-arcade" }, "issues": [{ "key": "ARC-1", "id": "<item-id>", "wave": 1, "type": "story", "status": "todo", "title": "...", "branch": "...", "dependsOn": [...] }] }`.
3. Return `artifacts_dir: "docs/tui-arcade"`, `tracker_project: "ARC"`, and the created `ARC-*` keys and branch names to record in `BATCH.md`.
