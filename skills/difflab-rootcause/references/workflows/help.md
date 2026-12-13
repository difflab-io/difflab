# Workflow: rootcause help

Explain what `difflab-rootcause` does in plain language:

- Reproduces a bug or failing check locally and isolates the exact root cause.
- Consumes an existing `BLAME.md` artifact when available, defines the smallest safe fix boundary + regression test, and flags when a fix must escalate to `autospec`.
- Scaffolds a durable `ROOTCAUSE.md` artifact from the `root-cause` template at `.difflab/rootcauses/YYMMDD-{issueId}-{shortDesc}/ROOTCAUSE.md` so it syncs with `difflab sync` and feeds `difflab-plan` inside `autofix`.

Example requests:

- "Root cause DIFF-376" -> `rootcause new DIFF-376`
- "Isolate why `difflab sync` fails on symlinked plans" -> `rootcause new`
