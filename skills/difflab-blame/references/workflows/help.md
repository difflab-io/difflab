# Workflow: blame help

Explain what `difflab-blame` does in plain language:

- Traces a bug report, stack trace, or revert/fix PR back to the introducing commit, PR, and originating Difflab flow run.
- Scaffolds a durable `BLAME.md` report from the `blame-report` template at `.difflab/blames/YYMMDD-{issueId}-{shortDesc}/BLAME.md` so it syncs with `difflab sync`.
- Feeds `defects_caused` metrics via MCP `flow_event` when invoked from `autoblame`.

Example requests:

- "Blame DIFF-376 locally" -> `blame new --local DIFF-376`
- "Trace which commit introduced this panic in sync.ts" -> `blame new`
