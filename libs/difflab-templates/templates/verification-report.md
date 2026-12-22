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
- **Observed:** {{One short plain-English sentence stating what the artifact shows without code jargon, JSON keys, or enumerating internal paths or symbols.}}

<!-- Required inline evidence (strictly preserve the YAML frontmatter and four canonical sections above/below; never append test-count dumps such as Automated Checks Run or use linter/validator/test-runner pass banners as evidence):
- Never leave a bare artifact link. Flow tersely like a manual testing session (Before -> Action -> After -> Audit) with a 1-line bold provenance label immediately above EVERY code block, table, and image (naming whether it came from the E2E harness, CLI stdout/stderr, app debug logs, or an independent disk/DB scan—explicitly distinguishing independent audits from CLI self-report).
- Embed screenshots and images inline with ![caption](relative-path); for videos > 10 MiB stored outside the synced store, embed a key-frame screenshot or annotated caption alongside the path and SHA-256.
- For file or migration changes, show focused indented trees, unified -/+ diffs, and concise Markdown reconciliation tables instead of monolithic raw JSON blobs or flat path dumps.
- Use tilde fences (~~~diff ... ~~~) whenever an inline snippet itself contains triple-backtick fences.
- Omit debug logs when outside-in evidence already proves the behavior; when included, require real chronological timestamps, ⚪ DEBUG / 🔵 INFO badges, and concise key=value invariants (no synthetic identical timestamps, double-prefixed levels, inline JSON blobs, or empty milestone-only lines).
- Mandatory reviewer-readability pass before finalizing: re-read the completed evidence document as a reviewer with little knowledge of the implementation and verify they can rapidly understand what is tested and confirm correctness from this report alone; revise any unclear entry before assigning pass. -->

## Issues and Limits

- {{Defect, verification cheat, missing scope item, or inspection limit, or None.}}

## Verdict

{{One to two plain sentences justifying pass, fail, or blocked, confirming the report passed the reviewer-readability check (understandable and verifiable at a glance without reading implementation code).}}
