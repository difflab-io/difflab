---
name: difflab-import
description: Import historical runs, specs, plans, reviews, and session usage from external agentic workflow systems or legacy directories into Difflab artifacts and metrics with explicit provenance and compatibility notes. Triggers on difflab import, import flows, migrate legacy flows, import from spec kit, import workflow history.
compatibility: Requires local filesystem read access to source directories, Difflab templates (via Difflab MCP `scaffold` or `difflab templates`), and an initialized Difflab store (`~/.difflab`, or `$DIFFLAB_HOME` if set).
---

# Difflab import

This is an open-ended Agent Skill for migrating historical workflow artifacts from other agentic factories or custom spec, review, and bugfix systems into Difflab. Do not assume a fixed folder layout. Ask the user where their legacy artifacts and agent session logs live, inspect samples read-only, map them to Difflab artifacts, preview the migration plan, and write only after explicit confirmation.

## Dispatch

- `import` / `migrate` / open-ended migration request: read `references/workflows/import.md` and `references/format-mapping.md`.
- `help` or uncertain request: explain supported sources (spec-driven frameworks, review logs, automated bugfix runs, and local session stores), preview-first safety, and provenance tagging.

## Safety boundaries

- Never mutate or delete source directories. Treat every external system directory and session log store as strictly read-only.
- Never write into `~/.difflab` (or `$DIFFLAB_HOME`) without explicit user confirmation of the dry-run mapping plan.
- Never overwrite existing native Difflab `FLOW.md`, `PLAN.md`, or `REVIEW.md` files. Namespace imported slugs (for example `YYMMDD-<source>-<slug>`).
- Mark every imported artifact clearly as imported in YAML frontmatter (`imported: true`, `imported_from`, `legacy_source`, and `compatibility_notes`) so compatibility gaps stay visible in both files and the Difflab UI.
- Never fabricate missing dates, PR URLs, token counts, or statuses; record explicit compatibility notes when fields are missing or normalized.
- Always work systematically with explicit coverage tables (`month | runs | with branch | with PR | with issue | with session`) so gaps in PR links, issue-tracker links (Linear, Jira, GitHub Issues), and session attribution are surfaced and closed before finishing.
- Persist the full import inventory (`inventory.md` and `inventory.json`) under `~/.difflab/imports/` (or `$DIFFLAB_HOME/imports/`) so the user can inspect, audit, and backtrack every mapped artifact, workspace, PR, issue, and harness attribution.
- Never attribute legacy imported runs to `difflab-bot`; attribute automated runs to the actual harness or legacy source. When an imported repository does not yet belong to a Difflab workspace, ask the user whether to map it into an existing workspace or create a new one.

If Difflab CLI or repository setup is missing or broken, invoke [difflab doctor](../difflab-doctor/SKILL.md) to diagnose it first.
