---
title: '{{title}}'
verdict: '{{pass | fail | blocked}}'
kind: '{{verification | regression}}'
target: '{{phase-or-review-target}}'
revision: '{{commit-sha-or-working-tree}}'
verifier: '{{actual-model-identity}}'
scope_source: '{{acceptance-criteria | e2e-suite | capability-inference | mixed}}'
---

# Verification: {{title}}

## Scope

- {{Determination of what must be tested for this target, explicitly incorporating any verification or regression guidance and overrides from `AGENTS.md` alongside phase acceptance criteria, the repository's full E2E suite, or inferred core product capabilities.}}

## Evidence

### {{Topic, acceptance criterion, or baseline flow}}

- **Artifact:** [{{artifact-name}}]({{relative-artifact-path}})
- **Source:** {{bdd (<spec-file> — "<test-name>") | supplemental (<live-action>)}}
- **Methodology:** {{Short plain phrase for how it ran (for example "Live browser tab snapshots", "Outside-in test logs + live CLI output", or "Test logs + service debug logs"), noting any mocks or CI-only replays.}}
- **Observed:** {{Short plain-English sentence or concise bullets stating what the artifact shows (for example "Logs show no templates before, installed templates after the CLI call."). Avoid listing file or class names.}}

<!-- Optional inline preview: embed visual artifacts with ![caption](relative-path) or paste a short, optionally annotated fenced snippet for text, JSON, diff, or log artifacts. -->

## Issues and Limits

- {{Defect, verification cheat, missing scope item, or inspection limit, or None.}}

## Verdict

{{One to two plain sentences justifying pass, fail, or blocked.}}
