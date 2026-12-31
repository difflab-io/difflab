---
title: '{{title}}'
mode: '{{plan | review | refactor | merge}}'
status: draft
base_branch: '{{base-branch}}'
artifacts_dir: '{{artifacts-dir}}'
tracker_project: '{{tracker-project-or-none}}'
branch: '{{plan-branch}}'
issue: '{{issue-or-none}}'
---

# {{title}}

## Intent

[State the multi-PR or project-level outcome, why it spans multiple pull requests, and how to know the batch succeeded.]

## Strategic Artifacts

- [Path to ADR, software architecture design, PRD, or `none` when keeping planning notes inline.]

## Execution Policy

- Mode: `{{plan | review | refactor | merge}}`
- Base branch: `{{base-branch}}`
- Plan branch: `{{plan-branch}}` (dedicated Wave 0 branch/worktree stacked by Wave 1+ PRs and landed first via `batch merge`)
- Default handoff gate: `pr-open` (stacked PRs targeting upstream PR branch, landed via `batch merge`; override per item with `merged` for cross-repo/release gates or `local-done` when reviewing)
- Tracker sync target: `{{tracker-project-or-none}}`
- Orchestration hook: `on-batch-go` (optional; falls back to isolated `git worktree` + subagents when absent)
- Sync hook: `on-batch-sync` (optional; falls back to `BATCH.md`, `logs.txt`, and native subagent messaging when absent)

## Dependency Graph

```mermaid
flowchart LR
  W0["Wave 0: {{plan-item-id}}"] --> W1["Wave 1: {{item-id}}"]
  W1 --> W2["Wave 2: {{next-item-id}}"]
```

## Waves

### Wave 0: [Strategic plan and ADRs]

- [ ] `{{plan-item-id}}` — [Strategic plan, ADRs, and architecture docs]
  - Status: `pending`
  - Handler: `batch new`
  - Depends on: `none`
  - Handoff: `pr-open`
  - Branch: `{{plan-branch}}`
  - Issue: `{{issue-or-none}}`
  - PR: `{{pr-url-or-none}}`
  - Objective: [Author and open the root plan/ADR PR targeting `base_branch` so all implementation waves stack cleanly on top.]

### Wave 1: [Foundation outcome]

- [ ] `{{item-id}}` — [Item title]
  - Status: `pending`
  - Handler: `flow go autospec`
  - Depends on: `{{plan-item-id}}`
  - Handoff: `pr-open`
  - Branch: `{{branch-or-none}}`
  - Issue: `{{issue-or-none}}`
  - PR: `{{pr-url-or-none}}`
  - Objective: [Scoped PR-sized outcome and acceptance criteria.]

### Wave 2: [Parallel or dependent outcome]

- [ ] `{{next-item-id}}` — [Item title]
  - Status: `pending`
  - Handler: `flow go autospec`
  - Depends on: `{{item-id}}`
  - Handoff: `pr-open`
  - Branch: `{{branch-or-none}}`
  - Issue: `{{issue-or-none}}`
  - PR: `{{pr-url-or-none}}`
  - Objective: [Scoped PR-sized outcome and acceptance criteria.]

## Blockers

None.

## References

- [Related issue tracker project, ADR, design doc, or repository path.]
