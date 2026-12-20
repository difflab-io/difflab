---
title: '{{title}}'
verdict: '{{pass | fail | blocked}}'
target: '{{phase-or-review-target}}'
revision: '{{commit-sha-or-working-tree}}'
verifier: '{{actual-model-identity}}'
---

# Verification: {{title}}

## Methodology

{{How verification ran: real boundaries exercised, inputs or fixtures used, and any mocks, stubs, or recorded replays.}}

## Evidence

### {{Acceptance criterion or behavior under test}}

- **Artifact:** [{{artifact-name}}]({{relative-artifact-path}})
- **Source:** {{bdd | supplemental}}
- **Proves:** {{Exact behavior and real boundary this artifact actually exercises, plus any mock, stub, or replay limit.}}
- **Observed:** {{Concrete details observed inside the opened artifact, such as visual state and timestamps, exact before/after JSON fields, or pretty log lines.}}

<!-- Optional inline preview: embed visual artifacts with ![caption](relative-path) or paste a short, optionally annotated fenced snippet for text, JSON, diff, or log artifacts. -->

## Issues and Limits

- {{Defect, verification cheat, low-value artifact, or inspection limit, or None.}}

## Verdict

{{One to two plain sentences justifying pass, fail, or blocked.}}
