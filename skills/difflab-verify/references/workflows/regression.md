# Regression testing

Follow these steps to verify baseline end-to-end regression safety at every PR boundary (or per phase when phases map to separate PR boundaries). Never skip regression testing on internal library, backend, or CLI refactor PRs and never defer it to the end of a stacked PR series.

## 1. Determine required regression scope

Resolve required baseline checks in strict priority order:

1. **Read `AGENTS.md` verification and regression sections first:** Inspect root and package `AGENTS.md` files for any `Verification`, `Regression Testing`, or `Testing` rules that fine-tune which E2E suites, isolated local store imports, read-only UI tab snapshots, smoke flows, or exclusions apply to this repository. Written repository rules take precedence over generic inference.
2. **Inspect the repository's full E2E and automated verification suite:** Scan `e2e/` (or `tests/e2e/`, Playwright/Cypress configs, and `mise.toml` E2E tasks, excluding CI-only replay suites) to identify existing live end-to-end checks covering core product surfaces (UI rendering, primary interactive flows, CLI commands, APIs, migrations).
3. **Infer uncovered core capabilities when E2E coverage is absent or incomplete:** Inspect app routes, navigation tabs, CLI subcommands, and local dev/store tasks to identify core user-facing capabilities not yet covered by automated E2E specs (for example read-only UI snapshots across every app tab against an isolated synced local store, core search flows, or an end-to-end smoke flow producing expected artifacts and metrics).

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

## 4. Scaffold `verification-report` and assign verdict

1. Scaffold the `verification-report` template for regression without overwriting:

   ```text
   scaffold({name:"verification-report", cwd:<absolute repository root>, path:"<relative-evidence-dir>", filename:"regression-testing.md"})
   ```

   If MCP `scaffold` lacks `verification-report`, run `difflab templates scaffold verification-report <relative-evidence-dir> <filename> --cwd <absolute repository root>`.

2. Strictly preserve the scaffolded template's required YAML frontmatter keys and four canonical sections (`## Scope`, `## Evidence`, `## Issues and Limits`, `## Verdict`) without appending `## Automated Checks Run` test-count dumps. Follow [verifiability standards](../standards.md), recording how the baseline scope was chosen (`AGENTS.md` overrides, E2E checks, and inferred core capabilities), keeping `Observed:` to one plain-English sentence without code jargon, and placing a 1-line bold provenance label above every embedded screenshot (`![caption](relative-path)`), table, and fenced command/log snippet—never bare artifact links or raw dumps.
3. Run a mandatory reviewer-readability pass before finalizing: re-read the report and confirm a reviewer with little knowledge of the implementation can rapidly understand what baseline flows were tested and verify correctness from the regression report alone; revise any unclear entry first.
4. Assign the verdict:
   - `pass`: every scoped baseline check ran live against the current revision, its artifacts were directly opened and inspected, the report passes the reviewer-readability check on its own, and zero regressions remain.
   - `fail`: any regression defect, missing baseline coverage, failed reviewer-readability check, or verification cheat was found.
   - `blocked`: required live checks or artifacts could not be run or opened in the current environment.
