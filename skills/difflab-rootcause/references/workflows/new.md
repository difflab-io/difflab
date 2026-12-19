# Workflow: rootcause new

1. Confirm the absolute checkout root and initialized `.difflab` store. Resolve the target input (issue key or URL, failing test or CI log, error trace, defect description, or path to an existing `BLAME.md`). If the target is missing or ambiguous, ask one focused question before proceeding.
2. Extract the issue identifier (`issueId`, lowercase hyphenated) when present and derive a short lowercase hyphenated description (`shortDesc`). Compute the target directory `.difflab/rootcauses/YYMMDD-{issueId}-{shortDesc}` (or `.difflab/rootcauses/YYMMDD-{shortDesc}` if no issue key exists). Verify `ROOTCAUSE.md` does not already exist there.
3. Check `.difflab/blames/` for an existing `BLAME.md` matching the issue or symptom and read it when present. Never assume blame evidence is complete without verifying it against the current code.
4. Reproduce the failure locally using the project's task runner (`mise`) or a minimal focused command. Record the exact command or steps, observed failure, and expected behavior. If a temporary probe is needed to confirm reproduction, revert it before finishing so the working tree stays clean.
5. Trace execution from the failing boundary to the underlying root cause. Cite exact file paths, line ranges, and symbols, and explain why the failure occurs.
6. Trace backwards from the faulty lines to the originating change and intent:
   - Run `git blame` and `git log` on the faulty lines and symbols to find the introducing commit SHA (reusing verified evidence from `BLAME.md` when present, or invoking [difflab-blame](../../../difflab-blame/SKILL.md) first if defect attribution has not been recorded yet).
   - Resolve the introducing commit's originating PR or MR (`gh` or `glab` when authenticated) and linked ticket key.
   - Look up any matching Difflab flow run (`.difflab/flows/*/FLOW.md`) and plan (`.difflab/plans/*/PLAN.md`) by branch, PR, ticket key, or commit window.
   - Read the originating PR, ticket, and flow/plan to capture the original requirement and invariants the fix must preserve. If history is inconclusive, record what is missing without guessing.
7. Define the minimal fix boundary:
   - Smallest code change that fixes the root cause while preserving the originating intent, without unrelated refactoring.
   - Focused regression test that fails before the fix and passes after.
   - Explicit out-of-scope items that must not be touched during `autofix`.
   - Escalation check: mark `minimal-fix` when the fix stays localized, or `escalate-to-autospec` when it requires architectural, public API, or schema changes.
8. Scaffold `ROOTCAUSE.md` via MCP `scaffold({name:"root-cause",cwd:<absolute-root>,path:".difflab/rootcauses/YYMMDD-{issueId}-{shortDesc}",filename:"ROOTCAUSE.md"})` (or `difflab templates scaffold root-cause ...` if MCP is unavailable). Fill the YAML frontmatter (`title`, `status`, `date`, `issue`, `blame_artifact`, `originating_commit`, `originating_pr`, `originating_ticket`, `originating_flow_or_plan`, `recommended_scope`) and every required heading, setting `status: complete` (or `blocked` if unreproducible), and return the verified absolute `ROOTCAUSE.md` path.

## Dry run

If asked for a dry run, print the intended `.difflab/rootcauses/.../ROOTCAUSE.md` path and reproduction commands without running them or creating files.
