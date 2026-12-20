# Verifiability standards

Every verification pass and BDD test suite must produce and inspect human-verifiable artifacts that prove observable behavior from the caller or end-user perspective. Never couple verification artifacts or tests to private functions or internal mocks.

## Accepted evidence by application surface

| Surface | Required human-verifiable artifacts | Minimum direct inspection |
| --- | --- | --- |
| Web, desktop, and UI flows | Video replays (`.webm`, `.mp4`, `.mov`), Playwright traces, and before/after screenshots (`.png`, `.webp`) covering key states and error views. | Open and view the video frames, trace steps, or screenshots directly. Confirm layout, copy, state transitions, and absence of console or visual errors. |
| CLIs and backend services | Application-generated debug logs (structured runtime logs emitted by the application showing domain events, inputs, state transitions, and outputs, rendered into a pretty-printed human-readable view) and real CLI invocation `stdout`/`stderr` captures showing user-visible CLI output. Never use test-runner logs (`bun test`, `jest`, `vitest`, `pytest` pass/fail summaries). | Read the actual prettified application debug log or CLI output file. Cite concrete application events, state transitions, or user-visible CLI lines. |
| APIs and file workflows | Before-and-after HTTP request/response JSON payloads, database state snapshots, or generated file diffs. | Read both before and after payloads or diffs. Cite exact status codes, fields, and mutated vs unchanged state. |
| TUIs and interactive terminals | Terminal session recordings (`.cast` or rendered video) and screen snapshots with ANSI-stripped pretty text variants alongside raw captures. | Inspect the rendered frames or ANSI-stripped snapshots directly to confirm screen state, keystroke handling, and exit behavior. |
| Libraries, SDKs, and parsers | Golden input-to-output snapshots, before-and-after serialized outputs, and structured debug traces of public API contracts. | Read the input and resulting output snapshots. Confirm edge cases, error paths, and schema fidelity directly. |
| Migrations, data pipelines, and batch jobs | Before-and-after schema and row snapshots, dry-run versus applied diff reports, and reconciliation counts. | Read both snapshots and the diff summary. Confirm preserved records, migrated fields, and zero unexpected data loss. |
| Daemons, workers, webhooks, and MCP servers | Structured JSON-RPC or webhook request/response transcripts, state-transition logs, and side-effect summaries. | Read the actual protocol transcript and state log. Confirm exact payload contracts, retries, and persisted side effects. |

## Preview and storage rules

- Place small colocated artifacts (`<= 10 MiB` per file) in a non-dot directory beside the report: `evidence/artifacts/<scope>/` (for example `evidence/artifacts/phase-1/` or `evidence/artifacts/review/`). Never use a dot-prefixed directory such as `.artifacts/` because `difflab sync` skips dot-prefixed segments.
- Keep video replays or traces larger than `10 MiB` outside the synced store (such as `e2e/outputs/`) so `difflab sync` never fails on its 10 MiB per-file limit. Link them from the report with their path and SHA-256 hash.
- In `verification-report.md`, pair every `- **Artifact:** [name](path)` link with an inline preview right beneath `- **Observed:**`: an image embed (`![caption](./artifacts/...)`) for visual artifacts, or a short, optionally annotated fenced snippet for text, JSON, diff, or pretty-log artifacts.

## Verification cheats and blockers

Flag any of the following as a verification failure (and a `blocking` finding under `testing.verifiability` during code review):

- **Assertion-only or generation-only sign-off:** Declaring `pass` from green test counts, exit codes, or file existence without opening and reading or viewing the artifact contents.
- **Test-runner output disguised as evidence:** Citing test-runner stdout/stderr (`bun test`, `jest`, `vitest`, `pytest`, or `N pass, 0 fail` summaries) as an artifact under `## Evidence`. Test-runner logs only echo test assertions and never substitute for application-generated debug logs (prettified for readability), real CLI invocation outputs, before/after payloads, or UI replays.
- **Mocked-away behavior:** Mocking the core unit, parser, database contract, or boundary under test so assertions pass without executing real logic.
- **Tautological or meaningless artifacts:** Capturing empty logs, stubbed placeholder text, cropped blank screenshots, or raw dumps that do not show the claimed behavior.
- **Stale evidence:** Citing artifacts produced for an earlier commit SHA or before the latest source edit.
- **Uninspected delegation:** Accepting an earlier phase summary or author claim during final review without independently opening the underlying artifacts.
