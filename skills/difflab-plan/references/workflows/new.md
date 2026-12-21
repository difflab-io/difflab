# `plan new`

1. Confirm the absolute checkout root and initialized `.difflab` store. Select a supplied plan name first; otherwise use a unique matching intent/plan or infer a short slug from the inline request. If several candidates match, ask. An existing directory with only INTENT.md is a valid `new` target; an existing PLAN.md must not be overwritten (offer `plan update` instead).
2. If INTENT.md exists, read its filled content. If there is no usable inline request or filled intent, ask what to plan and offer context-derived choices before creating PLAN.md. Inline requests do not require or create INTENT.md; `plan init` is the separate manual-intent path. If the inline request conflicts with filled intent, ask which wins.
3. Prefer the exposed MCP tool: `scaffold({name:"spec-driven-plan",cwd:<absolute checkout root>,path:".difflab/plans/YYMMDD-{slug}",filename:"PLAN.md"})`. If unavailable, use `difflab templates scaffold spec-driven-plan .difflab/plans/YYMMDD-{slug} PLAN.md --cwd <absolute-root>` within current authorization. Read the resulting template, its YAML frontmatter (`title`, `status`, `branch`, `issue`), and its headings. Do not remove required headings. Fill the YAML frontmatter and body sections from the request and/or intent, retaining all applicable sections and phase checkboxes.
4. Read [the authoring guide](../authoring.md), invoke [difflab-writing-style](../../../difflab-writing-style/SKILL.md), invoke [difflab-bdd](../../../difflab-bdd/SKILL.md), and apply [verifiability standards](../../../difflab-verify/references/standards.md) while filling the document. Add missing subsections to an old/custom scaffold without removing its headings or human content. Do not modify the installed template. Make sure that requirements, visuals, interfaces, the `[M/A/D/R]` repo tree, the behavior flowchart, the `[M/A/D/R]` BDD test tree, and tasks agree. Add a `Testing` subsection under `Consequences` with a behavior flowchart, a matching BDD test tree (`given`/`when`/`then`), and expected human-verifiable artifacts tied to existing suites or clearly labeled manual acceptance. Include a per-phase verification gate under each phase's `Validation` block targeting `.difflab/plans/YYMMDD-{slug}/evidence/phase-N-evidence.md`. Do not invent an end-to-end harness. Keep conditional commit and green-CI gates when expected, including `plan go --commit`.
5. Leave implementation unchecked and do not delegate work. Report the exact PLAN.md path and INTENT.md only if one exists.

Dry run example:

```text
Request: “plan new audit export”
Would scaffold only .difflab/plans/261005-audit-export/PLAN.md from the inline request.
Would fill the template from the request, preserving headings; no worker or source edit runs.
```

A supplied request takes precedence over stale or conflicting intent only after showing the conflict and asking for clarification. Never silently overwrite either file.
