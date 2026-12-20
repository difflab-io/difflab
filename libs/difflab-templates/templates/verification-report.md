---
title: '{{title}}'
verdict: '{{pass | fail | blocked}}'
target: '{{phase-or-review-target}}'
revision: '{{commit-sha-or-working-tree}}'
verifier: '{{actual-model-identity}}'
---

# Verification: {{title}}

## Methodology

{{How verification ran: which BDD suite or live command executed, what real binary, service, database, or filesystem it exercised, whether outside-in test artifact logging or application debug logging was enabled, and that verification inspected the produced artifacts directly. Disclose any mocks, stubs, or CI-only replays—never run verification suites in replay mode for live verification.}}

## Evidence

### {{Acceptance criterion or behavior under test}}

- **Artifact:** [{{artifact-name}}]({{relative-artifact-path}})
- **Source:** {{bdd (<spec-file> — "<test-name>") | supplemental (<live-action>)}}
- **Proves:** {{Exactly what the test file or live check verifies, naming the real unmocked dependencies exercised (and confirming key dependencies are not mocked away), plus any scope limit.}}
- **Observed:** {{Concrete details observed inside the opened artifact (attributed to the service debug logs, outside-in test artifact, or visual capture—never phrased as manual commands when Source is bdd).}}

<!-- Optional inline preview: embed visual artifacts with ![caption](relative-path) or paste a short, optionally annotated fenced snippet for text, JSON, diff, or log artifacts. -->

## Issues and Limits

- {{Defect, verification cheat, low-value artifact, or inspection limit, or None.}}

## Verdict

{{One to two plain sentences justifying pass, fail, or blocked.}}
