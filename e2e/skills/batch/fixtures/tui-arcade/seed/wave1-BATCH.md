---
title: 'TUI Arcade: three games in a unified shell'
mode: spec-driven-dev
status: in progress
base_branch: main
artifacts_dir: docs/tui-arcade
tracker_project: ARC
branch: none
issue: none
---

# TUI Arcade: three games in a unified shell

## Intent

Deliver Snake, 2048, and Pong inside one unified TUI shell across stacked pull request waves.

## Strategic Artifacts

- `docs/tui-arcade/architecture.md`

## Execution Policy

- Mode: `spec-driven-dev`
- Base branch: `main`
- Default handoff gate: `pr-open`
- Tracker sync target: `ARC`
- Orchestration hook: `on-batch-go`

## Dependency Graph

```mermaid
flowchart LR
  Shell["Wave 1: tui-shell"] --> Snake["Wave 2: game-snake"]
  Shell --> G2048["Wave 2: game-2048"]
  Shell --> Pong["Wave 2: game-pong"]
  Snake --> Int["Wave 3: arcade-integration"]
  G2048 --> Int
  Pong --> Int
```

## Waves

### Wave 1: Unified TUI shell

- [x] `tui-shell` — Unified TUI shell and GameModule interface
  - Status: `completed`
  - Handler: `flow go autospec`
  - Depends on: `none`
  - Handoff: `pr-open`
  - Branch: `feature/arc-1-tui-shell`
  - Issue: `ARC-1`
  - PR: `local-pr://1`
  - Objective: Provide the shared `GameModule` contract and TUI shell launcher.

### Wave 2: Three parallel stacked games

- [ ] `game-snake` — Snake module stacked on tui-shell
  - Status: `pending`
  - Handler: `flow go autospec`
  - Depends on: `tui-shell`
  - Handoff: `pr-open`
  - Branch: `feature/arc-2-snake`
  - Issue: `ARC-2`
  - PR: `none`
  - Objective: Implement Snake conforming to `GameModule`.
- [ ] `game-2048` — 2048 module stacked on tui-shell
  - Status: `pending`
  - Handler: `flow go autospec`
  - Depends on: `tui-shell`
  - Handoff: `pr-open`
  - Branch: `feature/arc-3-2048`
  - Issue: `ARC-3`
  - PR: `none`
  - Objective: Implement 2048 conforming to `GameModule`.
- [ ] `game-pong` — Pong module stacked on tui-shell
  - Status: `pending`
  - Handler: `flow go autospec`
  - Depends on: `tui-shell`
  - Handoff: `pr-open`
  - Branch: `feature/arc-4-pong`
  - Issue: `ARC-4`
  - PR: `none`
  - Objective: Implement Pong conforming to `GameModule`.

### Wave 3: Integration

- [ ] `arcade-integration` — Unified menu wiring and end-to-end verification
  - Status: `pending`
  - Handler: `flow go autospec`
  - Depends on: `game-snake, game-2048, game-pong`
  - Handoff: `merged`
  - Branch: `feature/arc-5-integration`
  - Issue: `ARC-5`
  - PR: `none`
  - Objective: Wire all three games into the TUI shell and verify switching.

## Blockers

None.

## References

- `docs/tui-arcade/architecture.md`
- `.eval-tracker/issues.json`
