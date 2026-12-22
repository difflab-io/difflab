---
title: '{{title}}'
mode: '{{spec-driven-dev | review | refactor}}'
status: draft
base_branch: '{{base-branch}}'
artifacts_dir: '{{artifacts-dir}}'
tracker_project: '{{tracker-project-or-none}}'
branch: '{{branch-or-none}}'
issue: '{{issue-or-none}}'
---

# {{title}}

## Intent

[State the multi-PR or project-level outcome, why it spans multiple pull requests, and how to know the batch succeeded.]

## Strategic Artifacts

- [Path to ADR, software architecture design, PRD, or `none` when keeping planning notes inline.]

## Execution Policy

- Mode: `{{spec-driven-dev | review | refactor}}`
- Base branch: `{{base-branch}}`
- Default handoff gate: `merged` (override per item with `pr-open` or `local-done` when stacking or reviewing)
- Tracker sync target: `{{tracker-project-or-none}}`
- Orchestration hook: `on-batch-go`

## Dependency Graph

```mermaid
flowchart LR
  W1["Wave 1: {{item-id}}"] --> W2["Wave 2: {{next-item-id}}"]
```

## Waves

### Wave 1: [Foundation outcome]

- [ ] `{{item-id}}` — [Item title]
  - Status: `pending`
  - Handler: `flow go autospec`
  - Depends on: `none`
  - Handoff: `merged`
  - Branch: `{{branch-or-none}}`
  - Issue: `{{issue-or-none}}`
  - PR: `{{pr-url-or-none}}`
  - Objective: [Scoped PR-sized outcome and acceptance criteria.]

### Wave 2: [Parallel or dependent outcome]

- [ ] `{{next-item-id}}` — [Item title]
  - Status: `pending`
  - Handler: `flow go autospec`
  - Depends on: `{{item-id}}`
  - Handoff: `merged`
  - Branch: `{{branch-or-none}}`
  - Issue: `{{issue-or-none}}`
  - PR: `{{pr-url-or-none}}`
  - Objective: [Scoped PR-sized outcome and acceptance criteria.]

## Blockers

None.

## References

- [Related issue tracker project, ADR, design doc, or repository path.]
