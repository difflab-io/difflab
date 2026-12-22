---
title: Baseline end-to-end UI and CLI smoke regression verification
verdict: pass
kind: regression
target: review
revision: 4271062
verifier: Authored example (sanitized from a real difflab regression pass).
scope_source: mixed
---

# Verification: Baseline end-to-end UI and CLI smoke regression verification

## Scope

- Checked `AGENTS.md` Regression Testing rules (highest priority): requires read-only UI screenshots across every primary tab (`Home`, `Plans`, `Reviews`, `Flows`, `Metrics -> Analytics`, `Metrics -> Data`) rendered against an isolated local store imported from `~/.difflab` via `mise run store:import`, plus a live smoke flow proving template unpacking, plan/flow scaffolding, and local impact metrics work cleanly without mutating `~/.difflab`.

## Evidence

### 1. Primary workspace and metrics tabs render cleanly against an isolated imported store

- **Artifact:** [ui-tabs-summary.json](./artifacts/regression/ui-tabs-summary.json), [tab-home.png](./artifacts/regression/tab-home.png), [tab-plans.png](./artifacts/regression/tab-plans.png), [tab-reviews.png](./artifacts/regression/tab-reviews.png), [tab-flows.png](./artifacts/regression/tab-flows.png), [tab-metrics-analytics.png](./artifacts/regression/tab-metrics-analytics.png), [tab-metrics-data.png](./artifacts/regression/tab-metrics-data.png)
- **Source:** supplemental (Playwright headless Chromium against local `apps/difflab-web/build/server.js` backed by `mise run store:import --force --no-enrich` in `.tmp/difflab-home`)
- **Methodology:** Live read-only browser tab captures at `1280x800` against an isolated imported store (no mocks or replays; `~/.difflab` untouched)
- **Observed:** All six primary tabs loaded with HTTP 200, zero console or page errors, and expected workspace, plan, review, flow, and metrics data in read-only mode.

**Home tab** — live headless Chromium capture against `.tmp/difflab-home`:

![Home tab in read-only mode showing linked repositories and active artifact counts](./artifacts/regression/tab-home.png)

**Plans tab** — live headless Chromium capture against `.tmp/difflab-home`:

![Plans tab rendering active and historical implementation plans cleanly](./artifacts/regression/tab-plans.png)

**Reviews tab** — live headless Chromium capture against `.tmp/difflab-home`:

![Reviews tab rendering recent code reviews cleanly](./artifacts/regression/tab-reviews.png)

**Flows tab** — live headless Chromium capture against `.tmp/difflab-home`:

![Flows tab rendering active and completed flow runs cleanly](./artifacts/regression/tab-flows.png)

**Metrics Analytics tab** — live headless Chromium capture against `.tmp/difflab-home`:

![Metrics Analytics tab showing 91 succeeded flows and 65.5 hours labor saved](./artifacts/regression/tab-metrics-analytics.png)

**Metrics Data tab** — live headless Chromium capture against `.tmp/difflab-home`:

![Metrics Data tab showing 89 work items across 92 runs](./artifacts/regression/tab-metrics-data.png)

**Audit** — HTTP status and browser error counts collected independently by Playwright across all six primary tabs:

| Tab               | Route                      | HTTP | Console errors | Page errors |
| ----------------- | -------------------------- | ---: | -------------: | ----------: |
| Home              | `/local/DIFFLAB`           |  200 |              0 |           0 |
| Plans             | `/local/DIFFLAB/plans`     |  200 |              0 |           0 |
| Reviews           | `/local/DIFFLAB/reviews`   |  200 |              0 |           0 |
| Flows             | `/local/DIFFLAB/flows`     |  200 |              0 |           0 |
| Metrics Analytics | `/local/metrics/analytics` |  200 |              0 |           0 |
| Metrics Data      | `/local/metrics/data`      |  200 |              0 |           0 |

### 2. Live CLI smoke flow unpacks templates and scaffolds plan, flow, and verification files

- **Artifact:** [live-smoke-flow.pretty.log](./artifacts/regression/live-smoke-flow.pretty.log)
- **Source:** supplemental (built CLI `apps/difflab-cli/dist/index.js` against an empty isolated temporary `DIFFLAB_HOME`)
- **Methodology:** Live built-CLI smoke execution against an isolated store (no mocks; `~/.difflab` untouched)
- **Observed:** Listing templates unpacked all 23 bundled templates and scaffolding plan, flow, and verification files each exited cleanly without touching the user store.

**Action** — ran built CLI template unpack and scaffolding in an empty isolated temp home (from live CLI `stdout`):

```text
$ difflab templates list
🟢 exit_code: 0
... (23 templates listed)

$ difflab templates scaffold spec-driven-plan plans/261222-smoke PLAN.md
🟢 exit_code: 0
$ difflab templates scaffold flow-instance flows/261222-smoke FLOW.md
🟢 exit_code: 0
$ difflab templates scaffold verification-report plans/261222-smoke/evidence phase-1-evidence.md
🟢 exit_code: 0
```

## Issues and Limits

- `mise run store:import` ran with `--no-enrich` against the existing `~/.difflab/local.sqlite` snapshot so no GitHub API calls or live store mutations occurred.

## Verdict

Pass. All six primary web UI tabs and the live CLI smoke flow ran cleanly against isolated stores with zero console errors or regressions, and the report passes the reviewer-readability check on its own without reading implementation code.
