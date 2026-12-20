---
title: '{{title}}'
verdict: '{{pass | fail | blocked}}'
target: '{{phase-or-review-target}}'
revision: '{{commit-sha-or-working-tree}}'
verifier: '{{actual-model-identity}}'
---

# Verification: {{title}}

## Evidence

### {{Change-specific acceptance criterion}}

- **Artifact:** [{{artifact-name}}]({{relative-artifact-path}})
- **Source:** {{bdd (<spec-file> — "<test-name>") | supplemental (<live-action>)}}
- **Proves:** {{Exactly what the test file or live check verifies, naming the real unmocked dependencies exercised (confirming key dependencies are not mocked away), plus any scope limit or CI-only replay disclosure.}}
- **Observed:** {{Concrete details observed inside the opened artifact (attributed to the service debug logs, outside-in test artifact, or visual capture—never phrased as manual commands when Source is bdd).}}

<!-- Optional inline preview: embed visual artifacts with ![caption](relative-path) or paste a short, optionally annotated fenced snippet for text, JSON, diff, or log artifacts. -->

### Baseline regression: {{Core end-to-end product flow (for example UI render and primary search/user flow)}}

- **Artifact:** [{{baseline-artifact-name}}]({{relative-baseline-artifact-path}})
- **Source:** {{bdd (<spec-file> — "<test-name>") | supplemental (<live-action>)}}
- **Proves:** {{Live end-to-end baseline flow exercised against the current revision with zero mocks or replays, proving the product's core behavior did not regress even on internal or stacked-PR refactors.}}
- **Observed:** {{Concrete visual or functional state observed directly inside the opened baseline snapshot or trace.}}

## Issues and Limits

- {{Defect, verification cheat, low-value artifact, or inspection limit, or None.}}

## Verdict

{{One to two plain sentences justifying pass, fail, or blocked.}}
