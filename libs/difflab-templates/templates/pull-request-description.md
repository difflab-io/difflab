## Intent

{{One to three plain sentences stating the user problem, desired outcome, and why now.}}

## Changes

{{Terse, reviewer-oriented behavioral and design summary: what changed, key decisions, and risky areas to inspect. Do not dump file trees, [M/A/D/R] lists, or per-file inventories because the forge diff already lists changed files.}}

## Validation

<!-- Optional: include ### Testing ONLY if there is something non-obvious beyond CI (for example testing against tandem branches/linked PRs, manual commands, or live runs not executed in CI). Omit this subsection otherwise. -->

### Verification

#### {{Topic or behavior verified}}

{{Short methodology note (e.g. "Outside-in test logs + CLI output" or "Live browser screenshots") and concise plain-English bullets stating what was observed, with inline screenshots or collapsible <details> log/payload excerpts. Never pad with trivial CI test-pass counts.}}

### Regression Testing

#### {{Core capability or baseline flow verified}}

{{Live baseline regression evidence guided by AGENTS.md, the repository's full E2E suite, or inferred core capabilities (for example read-only UI snapshots across primary tabs or a live end-to-end smoke flow), with inline screenshots or collapsible <details> command/log snippets plus links to published verification/regression reports. Disclose anything not verified live.}}

## Further Work

{{Explicit follow-ups and deferred scope, or None.}}

## References

- Issue: {{issue_url_or_none}}
- Verification: {{verification_artifact_or_plan_link_or_none}}
