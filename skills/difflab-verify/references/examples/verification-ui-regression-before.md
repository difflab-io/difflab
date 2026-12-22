---
title: Baseline end-to-end regression
verdict: pass
kind: regression
target: review
revision: 016297c
verifier: Gemini Neon
scope_source: mixed
---

<!-- Anti-pattern reference example (BEFORE — do not imitate).
Sanitized from a real `difflab` regression report (DIFF-428) showing recurring UI & smoke regression defects:
1. Buried 4 of 6 primary tab screenshots (`tab-home.png`, `tab-plans.png`, `tab-reviews.png`, `tab-flows.png`) as bare Markdown links inside a multi-bullet `Observed:` list instead of embedding all 6 screenshots inline.
2. Stacked two unlabeled screenshots with no 1-line bold provenance labels.
3. Left the CLI smoke flow (`templates-list-before-after.txt`) as a bare artifact link with zero inline fenced command or output snippet.
4. Used multi-bullet `Observed:` lists with embedded file links instead of a single plain-English sentence paired with an independent audit table.
See verification-ui-regression-after.md for the corrected `difflab` UI and smoke regression report. -->

# Verification: Baseline end-to-end regression

## Scope

- Guided by `AGENTS.md` Regression Testing rules: live read-only UI snapshots across all 6 primary tabs (`Home`, `Plans`, `Reviews`, `Flows`, `Metrics -> Analytics`, `Metrics -> Data`) rendered by the rebuilt `difflab-web` bundle against an isolated local store imported from `~/.difflab` via `mise run store:import --force --no-enrich`.
- Selected from `e2e/` suite: live built-CLI template unpacking and scaffolding smoke flow (`e2e/cli/templates.spec.ts`).

## Evidence

### Read-only UI snapshots across all 6 tabs rendered from rebuilt web bundle

- **Artifact:** [tab-metrics-analytics.png](./artifacts/review/tab-metrics-analytics.png)
- **Source:** supplemental (headless Chromium against rebuilt `difflab-web` and isolated `.tmp/difflab-home`)
- **Methodology:** Live browser read-only tab snapshots (zero mocks or replays)
- **Observed:**
  - All 6 primary tabs (`Home`, `Plans`, `Reviews`, `Flows`, `Metrics -> Analytics`, `Metrics -> Data`) returned HTTP `200` with zero console or hydration errors.
  - Home displays all 8 workspaces and latest plan, flow, and review cards in read-only mode ([tab-home.png](./artifacts/review/tab-home.png)).
  - Plans, Reviews, and Flows tabs render real synced artifacts cleanly ([tab-plans.png](./artifacts/review/tab-plans.png), [tab-reviews.png](./artifacts/review/tab-reviews.png), [tab-flows.png](./artifacts/review/tab-flows.png)).
  - Metrics Analytics renders live charts (`89` succeeded flows, `64h` labor saved) and Metrics Data lists `87 items · 90 runs` cleanly ([tab-metrics-data.png](./artifacts/review/tab-metrics-data.png)).

![Metrics Analytics tab rendered against isolated local store](./artifacts/review/tab-metrics-analytics.png)

![Metrics Data tab listing 87 items and 90 runs](./artifacts/review/tab-metrics-data.png)

### Core CLI template unpacking smoke flow

- **Artifact:** [templates-list-before-after.txt](./artifacts/review/templates-list-before-after.txt)
- **Source:** bdd (`e2e/cli/templates.spec.ts` — "templates list should exit 0 without creating local.sqlite and install all built-in templates")
- **Methodology:** Outside-in test logs + live CLI output (no mocks or replays)
- **Observed:**
  - Isolated template store starts absent before the CLI call.
  - Listing templates exits `0` and installs all bundled templates and examples without mutating `~/.difflab`.

## Issues and Limits

- Store snapshot imported with `--no-enrich` to avoid external GitHub API churn; existing synced plans, reviews, flows, and metrics rendered intact.

## Verdict

Pass. Rebuilt `difflab-web` across all 6 UI tabs and live CLI template smoke flows were directly opened and inspected with zero regressions.
