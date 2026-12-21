---
title: '{{title}}'
verdict: '{{pass | fail | blocked}}'
target: '{{phase-or-review-target}}'
revision: '{{commit-sha-or-working-tree}}'
verifier: '{{actual-model-identity}}'
---

# Verification: {{title}}

## Evidence

### {{Acceptance criterion or behavior under test}}

- **Artifact:** [{{artifact-name}}]({{relative-artifact-path}})
- **Source:** {{bdd (<spec-file> — "<test-name>") | supplemental (<live-action>)}}
- **Methodology:** {{Short plain phrase for how it ran (for example "Outside-in test logs + live CLI output", "Live browser snapshots", or "Test logs + service debug logs"), noting any mocks or CI-only replays.}}
- **Observed:** {{Short plain-English sentence or concise bullets stating what the artifact shows (for example "Logs show no templates before, installed templates after the CLI call."). Avoid listing file or class names.}}

<!-- Optional inline preview: embed visual artifacts with ![caption](relative-path) or paste a short, optionally annotated fenced snippet for text, JSON, diff, or log artifacts. -->

## Issues and Limits

- {{Defect, verification cheat, low-value artifact, or inspection limit, or None.}}

## Verdict

{{One to two plain sentences justifying pass, fail, or blocked.}}
