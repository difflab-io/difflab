# Verify

Follow these steps for every `verify` invocation, whether called standalone, at a `difflab-plan` phase boundary, or during `difflab-review`.

## 1. Resolve target and acceptance criteria

1. Confirm the absolute repository root, initialized `.difflab` store, and current `HEAD` SHA or dirty working tree state.
2. Read the acceptance criteria for the target (the current `PLAN.md` phase and `Consequences -> Testing`, the branch diff and intent, or the supplied behavior). For baseline regression coverage at any PR boundary (or per phase when phases map to separate PR boundaries), follow [regression testing](regression.md): read `AGENTS.md` verification/regression rules first, then inspect the repository's full E2E suite, and infer any uncovered core product capabilities from routes, tabs, CLI commands, and dev tasks.
3. Determine the destination report paths and colocated artifact folder:
   - Plan phase boundary: `.difflab/plans/YYMMDD-{slug}/evidence/phase-N-evidence.md` and `evidence/artifacts/phase-N/`. Add a separate regression doc at `evidence/phase-N-regression.md` when each phase has its own PR boundary, or a single `evidence/regression-testing.md` (artifacts in `evidence/artifacts/regression/`) when one PR covers the plan.
   - Code review final pass: `.difflab/reviews/YYMMDD-{slug}/evidence/review-evidence.md`, sibling `.difflab/reviews/YYMMDD-{slug}/evidence/regression-testing.md`, and `evidence/artifacts/review/`.
   - Standalone verification: ask the user or target the active plan or review directory. Never overwrite an existing report file.

## 2. Collect BDD artifacts first, then supplement exhaustively

1. Read [verifiability standards](../standards.md).
2. Run or locate fresh, live BDD suite artifacts matching the target (`e2e` > `integration` > `unit`), such as retained outputs under `e2e/outputs/`, snapshots, traces, or pretty logs. Make sure that every artifact reflects the current revision and came from a live run—never run verification suites in replay mode (replays exist strictly for zero-cost CI regression checks, not live verification).
3. Open and inspect each BDD artifact directly (view screenshots or video frames, read focused before/after trees, unified diffs, real CLI invocation outputs, or structured `*.pretty.log` debug traces with real timestamps and `key=value` invariants). Never rely on test assertions, exit codes, recorded replays, test-runner pass/fail logs (`bun test`, `jest`, `pytest` summaries), or standalone validator/linter pass banners (`skills:validate`, `eslint`, `tsc`); citing pass banners or replay runs as live evidence is a verification cheat. Evaluate every artifact against the four-point quality test in [verifiability standards](../standards.md): authentic live source, clear before-and-after state, clear chain of events tied to code, and Simple English human-readable presentation. Reject monolithic raw JSON blobs, flat unindented path dumps, and synthetic, double-prefixed, or empty milestone-only debug logs.
4. Check whether the inspected BDD artifacts prove **both** every change-specific acceptance criterion and edge case **and** the product's core baseline end-to-end regression flows, and pass all four quality criteria. If any change-specific or baseline regression artifact is missing, stale, opaque, replay-only, or insufficient (for example an internal refactor PR that only emitted narrow module/CLI logs with no baseline UI/search snapshot), run live supplemental verification against the real public boundary, capture clear before -> action -> after or visual baseline artifacts, and open and inspect them directly.
5. In `--adversarial` mode, actively test negative cases, boundary inputs, and failure paths, and audit tests for mocked-away logic or tautological assertions.

## 3. Store artifacts and scaffold the report

1. Copy or save human-verifiable artifacts up to `10 MiB` into the non-dot colocated directory `evidence/artifacts/<scope>/`. Leave recordings larger than `10 MiB` in `e2e/outputs/` and record their path and SHA-256.
2. Scaffold `verification-report` without overwriting (one report for change verification and a sibling report for baseline regression per [regression testing](regression.md) at every PR boundary):

   ```text
   scaffold({name:"verification-report", cwd:<absolute repository root>, path:".difflab/plans/YYMMDD-{slug}/evidence", filename:"phase-N-evidence.md"})
   scaffold({name:"verification-report", cwd:<absolute repository root>, path:".difflab/plans/YYMMDD-{slug}/evidence", filename:"regression-testing.md"})
   ```

   If MCP `scaffold` lacks `verification-report` or is unavailable, run `difflab templates scaffold verification-report <relative-evidence-dir> <filename> --cwd <absolute repository root>`.

3. Strictly preserve the scaffolded template's required YAML frontmatter keys and four canonical sections (`## Scope`, `## Evidence`, `## Issues and Limits`, `## Verdict`); never omit required fields or sections or append `## Automated Checks Run` test-count dumps. Stamp `revision:` with the exact committed `HEAD` SHA before PR publication (never leave `revision: working-tree` or a pre-rebase / pre-address SHA on a published PR; when re-verifying after review-address fixes or rebases, refresh the existing report's `revision:` and live evidence sections in place after re-running live checks against the new `HEAD` SHA, noting the prior SHA in `## Scope`). Follow [verifiability standards](../standards.md): record scope (including `AGENTS.md` guidance and overrides), keep `Observed:` to one plain-English sentence without code jargon, and structure every evidence entry like a terse manual testing session (`Before` -> `Action` -> `After` -> `Audit`) with a 1-line bold provenance label above every code block, table, and image (explicitly distinguishing independent disk/DB audits from CLI self-report). Make every entry useful at a glance: embed Markdown images (`![caption](relative-path)`) for screenshots, use focused indented trees, unified diffs, concise Markdown tables, or short fenced shell/log snippets (without raw ANSI codes; omit debug logs if outside-in evidence suffices), wrap snippets containing backtick fences in tilde fences (`~~~diff` ... `~~~`), and never leave bare artifact links alone.

## 4. Run reviewer-readability pass, assign verdict, and log

1. Before assigning `pass`, run a mandatory reviewer-readability pass on every completed report: re-read the rendered report end to end and ask whether a reviewer with little knowledge of the implementation can rapidly understand what is tested and verify correctness from the evidence document alone. If any entry relies on insider jargon, bare links, raw dumps, or missing provenance, revise the report before finalizing.
2. Assign each report's verdict independently per the template instructions (overall boundary verification passes only when **both** the change verification report and baseline regression report pass):
   - `pass`: every required criterion or baseline regression check is backed by directly opened, fresh, live, non-cheated artifacts with concrete observed details, the report passes the reviewer-readability check on its own, and zero defects remain.
   - `fail`: any behavior defect, missing baseline regression report or coverage at a PR/phase boundary, bare artifact link lacking inline evidence, monolithic raw dump or unlabeled evidence block, mangled or empty debug log, validator/linter pass banner disguised as evidence, template frontmatter/section drift or appended test-count dump, failed reviewer-readability check, mocked-away test, tautological artifact, replay-as-live-verification cheat, or unverified claim was found.
   - `blocked`: required live runs or artifacts (including baseline regression snapshots) could not be generated or opened in the current environment. Never substitute `pass` when inspection or baseline coverage was skipped.
3. When running inside a plan or flow, append one summary line to the physical artifact directory via MCP `log_append` (for example `Phase 1 verification complete: pass (evidence + regression)` or `Phase 1 verification failed: <reason>`).
4. Report both verification and regression report paths, verdicts, inspected artifact paths, supplemental checks run, and any issues or limits.
