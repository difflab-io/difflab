# Workflow: blame new

1. Confirm the absolute checkout root and initialized `.difflab` store. Resolve the target input (issue key or URL, stack trace, bug description, or revert/fix commit SHA). If the target is missing or ambiguous, ask one focused question before proceeding.
2. Extract the issue identifier (`issueId`, lowercase hyphenated, for example `diff-123`) when present, and derive a short lowercase hyphenated description (`shortDesc`). Compute the target directory `.difflab/blames/YYMMDD-{issueId}-{shortDesc}` (or `.difflab/blames/YYMMDD-{shortDesc}` if no issue key exists). Verify `BLAME.md` does not already exist there.
3. Inspect the bug report, stack trace, or revert/fix diff to identify affected file paths, symbols, and line ranges. Check for an explicit revert trailer or `Fixes #PR` / issue reference first for a zero-ambiguity link.
4. Run `git blame` and `git log` on the affected lines and symbols to identify the commit SHA that introduced the regression. Resolve that commit's author, PR reference (`external_pr_ref`), branch name, and linked issue key (`external_issue_ref`).
5. Search prior Difflab runs (`.difflab/flows/` and `flow_runs` when accessible) by `external_pr_ref`, `branch_name`, `external_issue_ref`, or commit timestamp to identify an originating flow run (`blamedFlowRunId`).
6. Score confidence (`high`, `medium`, or `low`) strictly from verified evidence. If history is inconclusive, set `confidence: low`, `blamedFlowRunId: null`, and document the missing evidence. Never guess or invent a commit or flow run.
7. Scaffold `BLAME.md` via MCP `scaffold({name:"blame-report",cwd:<absolute-root>,path:".difflab/blames/YYMMDD-{issueId}-{shortDesc}",filename:"BLAME.md"})` (or `difflab templates scaffold blame-report ...` if MCP is unavailable). Fill the YAML frontmatter (`title`, `status`, `date`, `issue`, `confidence`, `blamed_commit`, `originating_pr`, `originating_flow_run`, `originating_author`) and all required headings without removing them, setting `status: complete` (or `inconclusive` when confidence is `low`).
8. When running inside an active flow, pass `{ blamedFlowRunId, blamedPrRef, blamedCommitSha, confidence, blamePath }` in `metricsJson` to MCP `flow_event(kind="finish")` so defect metrics update cleanly on `difflab sync`. Return the verified absolute `BLAME.md` path and concise attribution summary.

## Dry run

If asked for a dry run, print the intended `.difflab/blames/.../BLAME.md` path and Git commands without scaffolding files or recording metrics.
