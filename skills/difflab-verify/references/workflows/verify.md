# Verify

Follow these steps for every `verify` invocation, whether called standalone, at a `difflab-plan` phase boundary, or during `difflab-review`.

## 1. Resolve target and acceptance criteria

1. Confirm the absolute repository root, initialized `.difflab` store, and current `HEAD` SHA or dirty working tree state.
2. Read the acceptance criteria for the target (the current `PLAN.md` phase and `Consequences -> Testing`, the branch diff and intent, or the supplied behavior) AND identify the product's core end-to-end baseline flows required for regression prevention at this PR or phase boundary (for example, UI rendering plus core workflows such as search for a web/desktop app, or core CLI/API smoke flows for a headless app). Do not skip baseline regression flows on internal library, backend, or CLI refactor PRs or intermediate PRs in a stack.
3. Determine the destination report path and colocated artifact folder:
   - Plan phase boundary: `.difflab/plans/YYMMDD-{slug}/evidence/phase-N-evidence.md` and `evidence/artifacts/phase-N/`.
   - Code review final pass: `.difflab/reviews/YYMMDD-{slug}/evidence/review-evidence.md` and `evidence/artifacts/review/`.
   - Standalone verification: ask the user or target the active plan or review directory. Never overwrite an existing report file.

## 2. Collect BDD artifacts first, then supplement exhaustively

1. Read [verifiability standards](../standards.md).
2. Run or locate fresh, live BDD suite artifacts matching the target (`e2e` > `integration` > `unit`), such as retained outputs under `e2e/outputs/`, snapshots, traces, or pretty logs. Make sure that every artifact reflects the current revision and came from a live run—never run verification suites in replay mode (replays exist strictly for zero-cost CI regression checks, not live verification).
3. Open and inspect each BDD artifact directly (view screenshots or video frames, read prettified application-generated debug logs or real CLI invocation outputs, read before/after JSON payloads or diffs). Never rely on test assertions, exit codes, recorded replays, or test-runner pass/fail logs (`bun test`, `jest`, `pytest` summaries); citing test-runner output or a replay run as live evidence is a verification cheat. Evaluate every artifact against the four-point quality test in [verifiability standards](../standards.md): authentic live source, clear before-and-after state, clear chain of events tied to code, and Simple English human-readable presentation.
4. Check whether the inspected BDD artifacts prove **both** every change-specific acceptance criterion and edge case **and** the product's core baseline end-to-end regression flows, and pass all four quality criteria. If any change-specific or baseline regression artifact is missing, stale, opaque, replay-only, or insufficient (for example an internal refactor PR that only emitted narrow module/CLI logs with no baseline UI/search snapshot), run live supplemental verification against the real public boundary, capture clear before -> action -> after or visual baseline artifacts, and open and inspect them directly.
5. In `--adversarial` mode, actively test negative cases, boundary inputs, and failure paths, and audit tests for mocked-away logic or tautological assertions.

## 3. Store artifacts and scaffold the report

1. Copy or save human-verifiable artifacts up to `10 MiB` into the non-dot colocated directory `evidence/artifacts/<scope>/`. Leave recordings larger than `10 MiB` in `e2e/outputs/` and record their path and SHA-256.
2. Scaffold the report without overwriting:

   ```text
   scaffold({name:"verification-report", cwd:<absolute repository root>, path:".difflab/plans/YYMMDD-{slug}/evidence", filename:"phase-N-evidence.md"})
   ```

   If MCP `scaffold` lacks `verification-report` or is unavailable, run `difflab templates scaffold verification-report <relative-evidence-dir> <filename> --cwd <absolute repository root>`. If an older local template is installed, preserve the 5-field YAML frontmatter (`title`, `verdict`, `target`, `revision`, `verifier`) and 3 sections (`## Evidence`, `## Issues and Limits`, `## Verdict`).

3. Fill every `### <criterion>` subsection under `## Evidence`—covering **both** change-specific criteria and `### Baseline regression: <core flow>` entries—with:
   - `- **Artifact:**` link to the inspected file.
   - `- **Source:**` `bdd (<spec-file> — "<test-name>")` for BDD-produced artifacts, or `supplemental (<live-action>)` for verifier-run checks.
   - `- **Methodology:**` short human-readable statement of how it ran (for example `Live browser UI snapshots`, `Outside-in test logs + live CLI output`, or `Test logs + service debug logs`), disclosing any mocks or CI-only replays so key dependencies are not silently mocked away.
   - `- **Observed:**` short plain-English sentence(s) or concise bullets describing what was seen inside the opened artifact (for example `"Logs show no templates before, installed templates after the CLI call."`), avoiding clutter from file or class names and never phrasing BDD captures as manual commands, followed by an inline image preview (`![caption](path)`) or short annotated fenced snippet.
4. Record every defect, missing baseline regression snapshot, verification cheat, low-value artifact, or inspection limit under `## Issues and Limits` (or `- None.` when clean).

## 4. Assign verdict and log

1. Assign `verdict`:
   - `pass`: every change-specific acceptance criterion **and** the product's core baseline end-to-end regression flows are backed by directly opened, fresh, live, non-cheated artifacts with concrete observed details, and zero defects remain.
   - `fail`: any behavior defect, missing baseline end-to-end regression coverage at a PR/phase boundary, mocked-away test, tautological artifact, replay-as-live-verification cheat, or unverified claim was found.
   - `blocked`: required live runs or artifacts (including baseline regression snapshots) could not be generated or opened in the current environment. Never substitute `pass` when inspection or baseline coverage was skipped.
2. When running inside a plan or flow with a physical `logs.txt`, append one summary line via MCP `log_append` (for example `Phase 1 verification complete: pass` or `Phase 1 verification failed: <reason>`).
3. Report the exact verification report path, verdict, inspected artifact paths, supplemental checks run, and any issues or limits.
