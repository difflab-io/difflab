---
name: difflab-bdd
description: Behavior-driven development (BDD) guide for e2e, integration, and unit testing using behavior flowcharts, converging states, and verifiable artifacts.
---

# Difflab BDD

Model and test component behavior from the user's or caller's perspective. Use this skill when designing test plans in `/difflab-plan`, writing or reorganizing test suites, and evaluating test quality in `/difflab-review`.

## 1. Map behavior as a flowchart

Draw a Mermaid `flowchart TD` showing how user or caller actions move through context branches and states before writing or reviewing tests.

- Identify branches where multiple inputs or preconditions converge to a single intermediate state.
- Once branches converge to a verified state, test downstream transitions once from that converged state. Do not duplicate the full tail of the behavior tree across every upstream branch.
- Select test paths that cover distinct behavioral branches and state transitions rather than chasing line or function coverage.

```mermaid
flowchart TD
  Create["Create resource"] --> Valid{"Valid input?"}
  Valid -->|"no"| Reject["Reject; state unchanged"]
  Valid -->|"yes"| Saved["State: Pending resource saved"]
  Import["Import resource"] --> Saved
  Saved --> Activate["Activate resource"]
  Activate --> Active["State: Active resource"]
```

## 2. Mirror the flowchart in the BDD test tree

Translate the behavior flowchart directly into a nested `[M/A/D/R]` test tree using `given`, `when`, and `then` (or `it`) clauses:

- Start at the top level directly with `given <context>`, or use an optional top-level `describe`/`feature <name>` when helpful.
- Nest only to the depth needed:
  - Expand `when <action>` into child `then <outcome>` nodes when asserting multiple distinct outcomes or branches.
  - Collapse `when <action>, then <outcome>` into a single leaf test when no further nesting is needed.
- Nest `given` inside an outer `given` when grouping multiple large functions in a module or related endpoints.
- Flip `when` and `given` (`when <action>` -> `given <context>, then <outcome>`) when an action-first hierarchy makes the suite easier to read.
- Hoist shared setup and fixtures up to the enclosing `given` scope so leaf tests keep concise Arrange, Act, and Assert steps.

```text
src/
└── resources/
    └── [M] service.spec.ts
        ├── [A] given a new resource request
        │   ├── [A] when input is invalid, then it rejects without saving
        │   └── [A] when input is valid, then it saves a pending resource
        ├── [A] given an imported resource, when imported, then it reaches the pending state
        └── [A] given a pending resource (converged state)
            └── [A] when activated
                ├── [A] then status becomes active
                └── [A] then an activation log entry is recorded
```

## 3. Prioritize test layers (`e2e` > `integration` > `unit`)

| Layer | Scope | When to use |
| --- | --- | --- |
| `e2e` | External client over Playwright, HTTP/network, CLI subprocess, or stdio protocol. | Primary proof of user-observable application behavior. |
| `integration` | Module public APIs with real local stores/dependencies and minimal mocking. | Reduce `e2e` execution cost, test states hard to trigger through the UI, or decouple module contracts from UI/transport details. |
| `unit` | Focused pure functions or internal algorithms. | Performance-critical paths and complex algorithmic branches whose behavioral risk cannot be isolated cleanly through higher layers. |

## 4. Produce human-verifiable artifacts

Apply [verifiability standards](../difflab-verify/references/standards.md) when designing every test suite so tests prove observable behavior without coupling to internal implementation details:

- Capture artifacts matching the application surface that pass the four-point quality test in [verifiability standards](../difflab-verify/references/standards.md): authentic live source (real UI, outside-in test artifact logging such as before/after file trees and real CLI/API traces, or prettified application debug logs), clear before-and-after state, clear chain of events, and human-readable presentation that a reviewer can follow without reading test code.
- Choose the right logging layer for what is being proven: use outside-in test artifact logging (focused indented before/after directory trees, unified diffs, payloads, CLI traces, screenshots/videos) for visible external state transitions, and use structured application debug logs—emitted at service boundaries and sparingly in complex libraries—only to verify internal invariants or behaviors that outside-in observation alone cannot prove. Pairing outside-in test logs with internal application debug logs gives even stronger verifiability as long as the artifact clearly labels and distinguishes test-harness output from internal application logs so a reader can tell them apart immediately. Retain both machine-parseable raw JSONL (`*.log`) and file-friendly pretty logs (`*.pretty.log`) using UTF-8 color level badges (`⚪ TRACE`, `⚪ DEBUG`, `🔵 INFO`, `🟡 WARN`, `🔴 ERROR`, `💥 FATAL`, plus `🟢 exit_code: 0` / `🔴 exit_code: 1`) and `LEVEL|timestamp: [logger] message (key=value ...)` formatting with real chronological timestamps and without raw ANSI escape codes. Never riddle pure functions or small utilities with log statements, never emit synthetic timestamps, double-prefixed levels, inline JSON blobs, or empty milestone-only debug lines, and never substitute raw test-runner or validator/linter pass banners (`bun test`, `jest`, `pytest`, `eslint`, `tsc`, `skills:validate`) as evidence.
- Include reusable baseline end-to-end smoke checks in the E2E/BDD suite that produce human-verifiable snapshots of the product's core flows (for example UI rendering and primary workflows such as search, or core CLI/API commands) so every phase and PR boundary—even internal refactors—can verify baseline regression safety alongside change-specific tests.
- Run verification suites live against real boundaries, never in replay mode. Recorded replays exist strictly for zero-cost CI regression checks and must never substitute for live verification of a phase, diff, or pull request.
- Never design tests that cheat verification by mocking away the unit under test, using replay mode for live verification, asserting only exit codes or call counts without observable output, citing test-runner logs as evidence, or generating opaque, context-free, or tautological artifacts.

## 5. What not to test

- Do not test the structure or wording of static assets or templates.
- Do not test the test apparatus, harness, or fixtures themselves.
- Do not write regression tests for changes introduced within the same changeset or for alpha projects without users.
- Do not mock away the core contract under test or treat green assertions alone as a substitute for inspecting produced human-verifiable artifacts.
