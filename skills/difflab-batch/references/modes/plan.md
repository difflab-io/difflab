# Mode: `plan`

Use this mode to plan and deliver a multi-PR feature, subsystem, or whole project from strategic design through ordered implementation waves.

## Intake and strategic artifacts

1. Clarify the end-to-end outcome, target `base_branch`, and desired strategic document depth with the user:
   - Minimal: strategic summary and interface boundaries recorded inline in `BATCH.md`.
   - Standard: architecture design doc (`software-architecture-design` or `ui-component-architecture`) placed in the `artifacts_dir` returned by `on-batch-create` (or `.difflab/batches/YYMMDD-<slug>/docs/` when no hook is registered).
   - Full project: optional ADR via [difflab-adr](../../../difflab-adr/SKILL.md), architecture design doc, and PRD (`product-requirements-document`) placed in the `artifacts_dir` returned by `on-batch-create` (or `.difflab/batches/YYMMDD-<slug>/docs/` when no hook is registered).
2. Draft the selected strategic documents before decomposing waves so shared interfaces, schemas, and package boundaries stay consistent across PRs.

## Wave decomposition

1. Put foundational contracts, schemas, shared libraries, or core interfaces in Wave 1 so downstream PRs share stable boundaries without merge conflicts.
2. Put independent vertical slices, adapters, or feature modules that depend only on Wave 1 into Wave 2 so `batch go` can execute them in parallel.
3. Put cross-slice integration, end-to-end verification, and documentation polish into the final wave depending on all preceding slices.
4. Set `Handler` to `flow go autospec` for autonomous end-to-end PR items, or `plan new` followed by `plan go` when the user wants manual plan review before implementation.
5. Default intra-repo `Handoff` to `pr-open` so `batch go` produces a full stack of PRs across waves (each downstream wave branching from and targeting its upstream PR branch, ready to land bottom-up via `batch merge`). Use `Handoff: merged` for cross-repo or external release gates, or when the user explicitly requests merge-gated sequential waves.

## Tracker synchronization

When `on-batch-create` (or the user) configures an issue tracker (or local JSON/Markdown tracker target) and the user approves sync, create or link the parent project/initiative/milestone and one typed issue per wave item, preserving dependency links and writing back exact ticket keys and branch names into `BATCH.md`. When no tracker is configured, leave `tracker_project: none` and `Issue: none` and proceed without external writes.
