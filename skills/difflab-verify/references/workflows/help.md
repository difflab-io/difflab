# Verify help

`difflab-verify` verifies a plan phase, branch diff, or pull request by directly opening and inspecting human-verifiable artifacts. It consumes fresh BDD suite artifacts first, runs supplemental exhaustive verification whenever BDD artifacts are missing or insufficient, and writes a structured `verification-report` document.

## Usage

- "Verify phase 1 of the current plan." Scaffolds `.difflab/plans/YYMMDD-{slug}/evidence/phase-1-evidence.md` and stores small artifacts (`<= 10 MiB`) in `evidence/artifacts/phase-1/`.
- "Verify this diff --adversarial." Runs adversarial checks against edge cases and verification cheats, requiring direct inspection of every cited artifact.
- Called automatically at every phase boundary in `difflab-plan go` and during final verification in `difflab-review new`.

## Boundaries

- Verification never edits production source files, commits, pushes, or merges.
- A report with zero directly inspected artifacts cannot receive `verdict: pass`.
- Keep colocated artifacts inside non-dot `evidence/artifacts/<scope>/` (never `.artifacts/`) and keep files over `10 MiB` in `e2e/outputs/` linked by path and SHA-256.
