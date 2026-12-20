# Verifiability standards

Every verification pass and BDD test suite must produce and inspect human-verifiable artifacts that prove observable behavior from the caller or end-user perspective. Never couple verification artifacts or tests to private functions or internal mocks.

## Four-point artifact quality test

Inspect every artifact against all four criteria before accepting it as evidence. An artifact that comes from the right place but fails clarity, before/after state, or event ordering is a low-value artifact and cannot satisfy verification:

1. **Authentic live source:** Generated live by the real UI, real CLI subprocess, real API/database, or real application debug logger. Never substitute mocks, recorded replays, or test-runner pass/fail logs (`bun test`, `jest`, `vitest`, `pytest`). Recorded replays exist strictly for zero-cost CI regression checks and never count as live verification.
2. **Clear before and after state:** Explicitly shows the state before the action (for example a pretty directory tree with location, prior API/DB record, or before screenshot) and the resulting state after the action (for example the updated directory tree showing newly added files, mutated payload, or after screenshot).
3. **Clear chain of events and relationship to code (easy to follow):** Shows the chronological order from start to finish (before state -> exact command, request, or UI interaction -> application debug logs or command output -> after state) and makes clear which code path, command, or feature behavior produced each change.
4. **Simple English and unambiguous presentation (easy to read):** Uses plain Simple English labels, unambiguous descriptions, and pretty-printed formatting (indented file trees with explicit locations, formatted JSON/diffs, or prettified application logs) so a human verifier understands what happened on one read without guessing cryptic labels like "first call / second call" or opening test source code.

## Accepted evidence by application surface

| Surface | Required human-verifiable artifacts | Minimum direct inspection |
| --- | --- | --- |
| Web, desktop, and UI flows | Video replays (`.webm`, `.mp4`, `.mov`), Playwright traces, and before/after screenshots (`.png`, `.webp`) covering key states and error views. | Open and view the video frames, trace steps, or screenshots directly. Confirm layout, copy, state transitions, and absence of console or visual errors. |
| CLIs and backend services | Application-generated debug logs (structured runtime JSONL `*.log` paired with file-friendly `*.pretty.log` using UTF-8 color level badges `⚪ TRACE`, `🔵 DEBUG`, `🟢 INFO`, `🟡 WARN`, `🔴 ERROR`, `💥 FATAL` and `LEVEL\|timestamp: [logger] message` without raw ANSI escape codes) and real CLI invocation `stdout`/`stderr` captures (`🟢 exit_code: 0` / `🔴 exit_code: 1`). Never use test-runner logs (`bun test`, `jest`, `vitest`, `pytest` pass/fail summaries). | Read the actual `*.pretty.log` or CLI trace file. Cite concrete application events, state transitions, or user-visible CLI lines. |
| APIs and file workflows | Before-and-after HTTP request/response JSON payloads, database state snapshots, or generated file diffs. | Read both before and after payloads or diffs. Cite exact status codes, fields, and mutated vs unchanged state. |
| TUIs and interactive terminals | Terminal session recordings (`.cast` or rendered video) and screen snapshots with ANSI-stripped pretty text variants alongside raw captures. | Inspect the rendered frames or ANSI-stripped snapshots directly to confirm screen state, keystroke handling, and exit behavior. |
| Libraries, SDKs, and parsers | Golden input-to-output snapshots, before-and-after serialized outputs, and structured debug traces of public API contracts. | Read the input and resulting output snapshots. Confirm edge cases, error paths, and schema fidelity directly. |
| Migrations, data pipelines, and batch jobs | Before-and-after schema and row snapshots, dry-run versus applied diff reports, and reconciliation counts. | Read both snapshots and the diff summary. Confirm preserved records, migrated fields, and zero unexpected data loss. |
| Daemons, workers, webhooks, and MCP servers | Structured JSON-RPC or webhook request/response transcripts, state-transition logs, and side-effect summaries. | Read the actual protocol transcript and state log. Confirm exact payload contracts, retries, and persisted side effects. |

## Preview and storage rules

- **Log placement:** Emit structured debug logs at service boundaries (via injectable application loggers) and sparingly in complex libraries. Never riddle pure functions, small utilities, or simple data mappers with log statements; verify pure logic through before/after input-to-output snapshots and the calling service's logs.
- Place small colocated artifacts (`<= 10 MiB` per file) in a non-dot directory beside the report: `evidence/artifacts/<scope>/` (for example `evidence/artifacts/phase-1/` or `evidence/artifacts/review/`). Never use a dot-prefixed directory such as `.artifacts/` because `difflab sync` skips dot-prefixed segments.
- Keep video replays or traces larger than `10 MiB` outside the synced store (such as `e2e/outputs/`) so `difflab sync` never fails on its 10 MiB per-file limit. Link them from the report with their path and SHA-256 hash.
- In `verification-report.md`, pair every `- **Artifact:** [name](path)` link with an inline preview right beneath `- **Observed:**`: an image embed (`![caption](./artifacts/...)`) for visual artifacts, or a short, optionally annotated fenced snippet copied from the file-friendly pretty log (`*.pretty.log` with UTF-8 color level badges and zero raw ANSI escape codes), before/after JSON, or directory tree trace for text-based artifacts.

## Verification cheats and blockers

Flag any of the following as a verification failure (and a `blocking` finding under `testing.verifiability` during code review):

- **Assertion-only or generation-only sign-off:** Declaring `pass` from green test counts, exit codes, or file existence without opening and reading or viewing the artifact contents.
- **Test-runner output disguised as evidence:** Citing test-runner stdout/stderr (`bun test`, `jest`, `vitest`, `pytest`, or `N pass, 0 fail` summaries) as an artifact under `## Evidence`. Test-runner logs only echo test assertions and never substitute for application-generated debug logs (prettified for readability), real CLI invocation outputs, before/after payloads, or UI replays.
- **Replay mode used for live verification or scope inflation:** Running a verification suite in replay mode (such as replaying committed recordings, VCR cassettes, or baseline Promptfoo fixtures) or mocking external boundaries and presenting that result as live verification. Recorded replays exist strictly for zero-cost CI regression checks—verification suites used for live verification of a phase, diff, or pull request must always run live. Every report must disclose mocks, stubs, and CI-only replays upfront in `## Methodology` and state what each test actually exercises (and does not prove) in `- **Proves:**` before `- **Observed:**`; if live execution cannot run in the current environment, record `blocked` or explicitly mark that criterion unverified rather than issuing `pass`.
- **Mocked-away behavior:** Mocking the core unit, parser, database contract, or boundary under test so assertions pass without executing real logic.
- **Tautological, opaque, or low-value artifacts:** Capturing empty logs, stubbed placeholder text, cropped blank screenshots, or context-free raw dumps (such as cryptic "first call / second call" lines without before/after state, locations, or a clear chain of events) that force a human reviewer to read test source code to understand what happened.
- **Stale evidence:** Citing artifacts produced for an earlier commit SHA or before the latest source edit.
- **Uninspected delegation:** Accepting an earlier phase summary or author claim during final review without independently opening the underlying artifacts.
