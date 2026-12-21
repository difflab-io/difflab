# Verify help

`difflab-verify` verifies a plan phase, branch diff, or pull request by directly opening and inspecting live human-verifiable artifacts. It uses the unified `verification-report` template to write change verification (`kind: verification` -> `phase-N-evidence.md` or `review-evidence.md`) and separate baseline regression verification (`kind: regression` -> `regression-testing.md`, or `phase-N-regression.md` when phases map to separate PR boundaries) with `## Scope` guided by `AGENTS.md` overrides, the repo's E2E suite, and inferred core capabilities.

## Usage

- "Verify phase 1 of the current plan." Scaffolds `.difflab/plans/YYMMDD-{slug}/evidence/phase-1-evidence.md` and stores small artifacts (`<= 10 MiB`) in `evidence/artifacts/phase-1/`.
- "Run regression verification for this PR." Scaffolds `evidence/regression-testing.md` (or `phase-N-regression.md` for per-phase PRs) using `verification-report` (`kind: regression`) and inspects live baseline artifacts.
- "Verify this diff --adversarial." Runs adversarial checks against edge cases and verification cheats, requiring direct inspection of every cited artifact.
- Called automatically at phase boundaries in `difflab-plan go` and during final verification in `difflab-review new`.

## Boundaries

- Verification never edits production source files, commits, pushes, or merges.
- A report with zero directly inspected artifacts cannot receive `verdict: pass`.
- Keep colocated artifacts inside non-dot `evidence/artifacts/<scope>/` (never `.artifacts/`) and keep files over `10 MiB` in `e2e/outputs/` linked by path and SHA-256.
