# Regression testing

Follow these steps to verify baseline end-to-end regression safety at every PR boundary (or per phase when phases map to separate PR boundaries). Never skip regression testing on internal library, backend, or CLI refactor PRs and never defer it to the end of a stacked PR series.

## 1. Determine required regression scope

Resolve required baseline checks in strict priority order:

1. **Read `AGENTS.md` verification and regression sections first:** Inspect root and package `AGENTS.md` files for any `Verification`, `Regression Testing`, or `Testing` rules that fine-tune which E2E suites, isolated local store imports, read-only UI tab snapshots, smoke flows, or exclusions apply to this repository. Written repository rules take precedence over generic inference.
2. **Inspect the repository's full E2E and automated verification suite:** Scan `e2e/` (or `tests/e2e/`, Playwright/Cypress configs, and `mise.toml` E2E tasks, excluding CI-only replay suites) to identify existing live end-to-end checks covering core product surfaces (UI rendering, primary interactive flows, CLI commands, APIs, migrations).
3. **Infer uncovered core capabilities when E2E coverage is absent or incomplete:** Inspect app routes, navigation tabs, CLI subcommands, and local dev/store tasks to identify core user-facing capabilities not yet covered by automated E2E specs (for example read-only UI snapshots across every app tab against an isolated synced local store, core search flows, or an end-to-end smoke flow producing expected artifacts and metrics).

Record `scope_source` in frontmatter as `e2e-suite`, `capability-inference`, or `mixed`.

## 2. Resolve destination report path

Keep regression reports separate from change-specific `phase-N-evidence.md` and `review-evidence.md` files:

- **Plan with one PR covering all phases (default):** `.difflab/plans/YYMMDD-{slug}/evidence/regression-testing.md` (colocated artifacts `<= 10 MiB` in `evidence/artifacts/regression/`).
- **Plan with per-phase PR boundaries (for example stacked PRs):** `.difflab/plans/YYMMDD-{slug}/evidence/phase-N-regression.md` per phase boundary (colocated artifacts `<= 10 MiB` in `evidence/artifacts/phase-N/`).
- **Code review final pass:** `.difflab/reviews/YYMMDD-{slug}/evidence/regression-testing.md` (colocated artifacts `<= 10 MiB` in `evidence/artifacts/review/`).

Never overwrite an existing report file.

## 3. Run live baseline checks and inspect artifacts directly

1. Read [verifiability standards](../standards.md).
2. Execute the selected baseline checks **live** against the current revision—never run regression checks in CI-only replay mode and never mock away core dependencies. Use isolated stores or read-only local snapshots so live user data (such as `~/.difflab`) is never mutated.
3. Directly open and inspect every produced artifact (view every captured tab screenshot or video frame, read outside-in before/after traces and labeled prettified application debug logs). Never sign off from exit codes or test-runner pass counts alone.

## 4. Scaffold `verification-report` (`kind: regression`) and assign verdict

1. Scaffold using the unified `verification-report` template without overwriting, setting `kind: regression`:

   ```text
   scaffold({name:"verification-report", cwd:<absolute repository root>, path:"<relative-evidence-dir>", filename:"regression-testing.md"})
   ```

   If MCP `scaffold` lacks `verification-report`, run `difflab templates scaffold verification-report <relative-evidence-dir> <filename> --cwd <absolute repository root>`.

2. Under `## Scope`, explicitly record what must be tested and why—citing `AGENTS.md` verification/regression guidance and overrides, selected `e2e/` checks, and any inferred core capabilities.
3. Fill every `### <core capability or baseline flow>` subsection under `## Evidence` with:
   - `- **Artifact:**` link to the inspected file.
   - `- **Source:**` `bdd (<spec-file> — "<test-name>")` or `supplemental (<live-action>)`.
   - `- **Methodology:**` short human-readable label (for example `Live browser read-only tab snapshots` or `Outside-in test logs + live CLI smoke flow`).
   - `- **Observed:**` short plain-English sentence(s) or concise bullets describing what was seen inside the artifact (no file/class-name clutter), followed by an inline image preview or short fenced excerpt.
4. Assign `verdict`:
   - `pass`: every scoped baseline check ran live against the current revision, its artifacts were directly opened and inspected, and zero regressions remain.
   - `fail`: any regression defect, missing baseline coverage, or verification cheat was found.
   - `blocked`: required live checks or artifacts could not be run or opened in the current environment.
