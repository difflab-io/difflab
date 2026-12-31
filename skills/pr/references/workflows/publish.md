# Mark a draft ready

Resolve the explicit PR/MR or the unique open one for the current branch. Confirm its repository, base and head, head commit SHA, URL, body, and draft state through [provider](../providers/index.md) metadata. If it is already ready, report that nothing changed. If it is closed or merged, stop. If several candidates match, ask which one.

## Pre-publish template and freshness gate

Before changing draft state, verify that neither the PR/MR description nor its linked verification reports have drifted from the latest pushed `HEAD` SHA:

1. **Template conformance:** Inspect the live PR/MR description and confirm it follows the installed `pull-request-description` template (`## Intent`, `## Changes`, `## Validation` with `### Verification` and `### Regression Testing` collapsible live excerpts, `## Further Work`, and `## References`) and accurately describes the current branch diff. Reject ad-hoc `Summary`/`Verification` bodies or stale descriptions written before review-address refactors or rebases.
2. **Evidence freshness:** Locate any linked plan or review verification reports (`.difflab/plans/<slug>/evidence/phase-*-evidence.md` and `regression-testing.md`, or `.difflab/reviews/<slug>/evidence/`). Confirm each required report has `verdict: pass` and a committed `revision:` frontmatter matching the pushed PR `HEAD` SHA (not `working-tree` and not an older pre-rebase or pre-address SHA).
3. **Remediate or stop on drift:** If the PR description fails template conformance or drifted from the latest diff, or if any required verification/regression report is missing or stale for the current `HEAD` SHA, do **not** silently publish. When active session permissions authorize updates, refresh stale evidence via [difflab-verify](../../../difflab-verify/SKILL.md) stamped with the current `HEAD` SHA and update the PR body via [update](update.md) before publishing; otherwise stop, report the exact stale reports or missing template sections, and ask the user how to proceed.

## Publish ready state

Explain that this action changes only the PR/MR's ready state. Pending review comments and draft notes remain unpublished, and no local commits are pushed. Warn about known unpushed changes or failing checks without silently performing another action. Confirm the target before changing its state, then verify and report the ready state, verified `HEAD` SHA, and URL. On failure report the forge error without claiming reviews were submitted. For submitting pending comments, use [approve](approve.md), [reject](reject.md), or [comment](comment.md) instead; do not preserve the source skill's combined publish behavior.
