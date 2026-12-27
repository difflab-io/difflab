# Mode: `refactor`

Use this mode to plan and execute cross-cutting or multi-PR refactorings while keeping `base_branch` green after every merged wave.

## Intake and invariants

1. Define the target end state, migration invariants (for example zero breaking public API changes during intermediate waves, zero dual-write drift, or preserved test parity), and baseline regression scope before splitting waves.
2. Record the refactoring strategy and invariants in an ADR or design doc under `artifacts_dir` when the change spans more than three PRs or alters public package boundaries; otherwise record them inline in `BATCH.md`.

## Wave decomposition

1. Wave 1 (additive preparation): introduce new abstractions, adapters, compatibility shims, or shared types without removing existing call sites so `base_branch` stays green and existing callers keep compiling.
2. Wave 2 (parallel consumer migration): group independent package or module migrations that depend only on Wave 1 into parallel PR items (`Handler: flow go autospec` or `plan new` + `plan go`). Keep disjoint file ownership across parallel items to avoid merge conflicts.
3. Wave 3 (cleanup and removal): depend on all Wave 2 migrations to remove deprecated shims, dead code, and temporary feature flags, then run full baseline regression verification.
4. Default intra-repo `Handoff` to `pr-open` between Wave 1 -> Wave 2 -> Wave 3 so `batch go` builds stacked PRs targeting each upstream PR branch (landed bottom-up via `batch merge`), using `Handoff: merged` for cross-repo/external gates or when explicitly requested.

## Verification gate

Every wave item in `refactor` mode must preserve existing end-to-end baseline behavior verified via [difflab-verify](../../../difflab-verify/SKILL.md) before advancing downstream waves.
