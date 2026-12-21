---
title: PR #37 baseline end-to-end regression
verdict: pass
target: review
revision: 5234f81
verifier: Authored example, not an executed verification.
scope_source: mixed
---

# Regression: PR #37 baseline end-to-end regression

## Scope

- Selected from `e2e/` suite: live browser inbox rendering (`e2e/web/ui-browser.spec.ts`) and core CLI template unpacking (`e2e/cli/templates.spec.ts`).
- Inferred from app routes and `mise.toml` tasks: read-only UI snapshots across every primary tab (`Plans`, `Reviews`, `Flows`, `Metrics`) against an isolated local store imported from `~/.difflab`, plus a live smoke flow run producing plans, flows, and impact metrics.

## Evidence

### Read-only UI snapshots across Plans, Reviews, Flows, and Metrics tabs

- **Artifact:** [tab-metrics-analytics.png](./artifacts/review/tab-metrics-analytics.png)
- **Source:** supplemental (headless Chromium against isolated store from `mise run store:import`)
- **Methodology:** Live browser read-only tab snapshots + API pretty logs (no mocks or replays)
- **Observed:**
  - Plans, Reviews, Flows, and Metrics tabs all load cleanly against the isolated local store with zero console or hydration errors.
  - Real synced plans, reviews, flow runs, and impact metrics render properly in each view.

![Metrics analytics tab rendering impact charts and summary cards](./artifacts/review/tab-metrics-analytics.png)

### End-to-end smoke flow produces plans, flows, and impact metrics

- **Artifact:** [smoke-flow-before-after.txt](./artifacts/review/smoke-flow-before-after.txt)
- **Source:** bdd (`e2e/cli/templates.spec.ts` — "templates list should exit 0 without creating local.sqlite and install all built-in templates")
- **Methodology:** Outside-in test logs + live CLI output (no mocks or replays)
- **Observed:**
  - Isolated store starts empty before the smoke flow runs.
  - CLI unpacks templates, scaffolds flow/plan artifacts, and enriches local metrics cleanly with exit code `0`.

## Issues and Limits

- None.

## Verdict

Pass. All E2E-discovered and capability-inferred baseline flows were inspected live against the current revision with zero regressions.
