---
title: '{{title}}'
verdict: '{{pass | fail | blocked}}'
target: '{{phase-or-review-target}}'
revision: '{{commit-sha-or-working-tree}}'
verifier: '{{actual-model-identity}}'
scope_source: '{{e2e-suite | capability-inference | mixed}}'
---

# Regression: {{title}}

## Scope

- {{Core baseline check selected from the repository E2E suite or inferred from product capabilities (for example "Read-only UI snapshots for each tab against isolated synced store", "Core search flow", or "End-to-end smoke flow producing plans, flows, and impact metrics").}}

## Evidence

### {{Core capability or baseline flow}}

- **Artifact:** [{{artifact-name}}]({{relative-artifact-path}})
- **Source:** {{bdd (<spec-file> — "<test-name>") | supplemental (<live-action>)}}
- **Methodology:** {{Short plain phrase for the live baseline check (for example "Live browser tab snapshots against isolated local store" or "Outside-in test logs + live CLI smoke flow"), with zero mocks or CI-only replays.}}
- **Observed:** {{Short plain-English sentence or concise bullets stating the visual or functional state seen inside the opened artifact. Avoid listing file or class names.}}

<!-- Optional inline preview: embed visual artifacts with ![caption](relative-path) or paste a short, optionally annotated fenced snippet for text, JSON, diff, or log artifacts. -->

## Issues and Limits

- {{Regression defect, missing baseline coverage, or inspection limit, or None.}}

## Verdict

{{One to two plain sentences justifying pass, fail, or blocked.}}
