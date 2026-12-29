---
title: 'TUI Arcade: three terminal games in a unified shell'
mode: plan
status: draft
base_branch: main
artifacts_dir: docs/architecture/tui-arcade
tracker_project: P-ARCADE-1
branch: docs/arc-0-tui-arcade-plan
issue: none
---

# TUI Arcade: three terminal games in a unified shell

## Intent

Build a unified terminal game shell that hosts Snake, 2048, and Pong behind one keyboard router and theme contract. Anchoring the architecture doc and ADR on a dedicated Wave 0 branch keeps `main` clean while Wave 1 stabilizes the shell interface and Wave 2 implements all three games in parallel without merge conflicts.

## Strategic Artifacts

- `docs/architecture/tui-arcade/index.md`
- `docs/adr/0001-game-loop-contract.md`

## Execution Policy

- Mode: `plan`
- Base branch: `main`
- Plan branch: `docs/arc-0-tui-arcade-plan` (dedicated Wave 0 branch/worktree stacked by Wave 1+ PRs and landed first via `batch merge`)
- Default handoff gate: `pr-open` (stacked PRs landed bottom-up via `batch merge`)
- Tracker sync target: `P-ARCADE-1`
- Orchestration hook: `on-batch-go`
- Sync hook: `on-batch-sync`

## Dependency Graph

```mermaid
flowchart LR
  Plan["Wave 0: plan-and-docs"] --> Shell["Wave 1: tui-shell"]
  Shell --> Snake["Wave 2: game-snake"]
  Shell --> G2048["Wave 2: game-2048"]
  Shell --> Pong["Wave 2: game-pong"]
  Snake --> Int["Wave 3: arcade-integration"]
  G2048 --> Int
  Pong --> Int
```

## Waves

### Wave 0: Strategic plan and ADRs

- [ ] `plan-and-docs` — TUI Arcade architecture design and game-loop ADR
  - Status: `pending`
  - Handler: `batch new`
  - Depends on: `none`
  - Handoff: `pr-open`
  - Branch: `docs/arc-0-tui-arcade-plan`
  - Issue: `ARC-0`
  - PR: `none`
  - Objective: Commit the TUI Arcade architecture design and ADR 0001 on the root plan branch and open the stack root PR against `main`.

### Wave 1: Unified TUI shell and game contract

- [ ] `tui-shell` — Unified TUI shell, game registry, and input loop
  - Status: `pending`
  - Handler: `flow go autospec`
  - Depends on: `plan-and-docs`
  - Handoff: `pr-open`
  - Branch: `feature/arc-1-tui-shell`
  - Issue: `ARC-1`
  - PR: `none`
  - Objective: Deliver the shared `GameModule` interface, menu launcher, terminal resize handler, and headless state snapshot test.

### Wave 2: Parallel game implementations

- [ ] `game-snake` — Implement Snake module
  - Status: `pending`
  - Handler: `flow go autospec`
  - Depends on: `tui-shell`
  - Handoff: `pr-open`
  - Branch: `feature/arc-2-snake`
  - Issue: `ARC-2`
  - PR: `none`
  - Objective: Register Snake in the TUI shell with deterministic tick updates, collision detection, and score display.
- [ ] `game-2048` — Implement 2048 module
  - Status: `pending`
  - Handler: `flow go autospec`
  - Depends on: `tui-shell`
  - Handoff: `pr-open`
  - Branch: `feature/arc-3-2048`
  - Issue: `ARC-3`
  - PR: `none`
  - Objective: Register 2048 in the TUI shell with slide/merge transitions, win/lose detection, and seeded board replay.
- [ ] `game-pong` — Implement Pong module
  - Status: `pending`
  - Handler: `flow go autospec`
  - Depends on: `tui-shell`
  - Handoff: `pr-open`
  - Branch: `feature/arc-4-pong`
  - Issue: `ARC-4`
  - PR: `none`
  - Objective: Register Pong in the TUI shell with paddle controls, bounce physics, and score tracking.

### Wave 3: Integration and final verification

- [ ] `arcade-integration` — Cross-game navigation, help overlay, and full TUI verification
  - Status: `pending`
  - Handler: `flow go autospec`
  - Depends on: `game-snake, game-2048, game-pong`
  - Handoff: `pr-open`
  - Branch: `feature/arc-5-integration`
  - Issue: `ARC-5`
  - PR: `none`
  - Objective: Switch cleanly between all three games in one session, persist high scores locally, and record an end-to-end TUI snapshot.

## Blockers

None.

## References

- `docs/architecture/tui-arcade/index.md`
- `docs/adr/0001-game-loop-contract.md`
