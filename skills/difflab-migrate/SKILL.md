---
name: difflab-migrate
description: Upgrade local Difflab stores, manifests, and historical Markdown artifacts safely across Difflab versions using auditable versioned migration guides. Triggers on difflab migrate, upgrade difflab store, migrate frontmatter, upgrade artifacts.
compatibility: Requires local filesystem access to ~/.difflab (or $DIFFLAB_HOME) and the difflab CLI for deterministic taxonomy and database checks.
---

# Difflab migrate

Run versioned Difflab upgrades with explicit inspection, backups, dry-run previews, and user confirmation. Never run blind bulk file rewrites.

## Dispatch

- `migrate [from-version] [to-version]` / upgrade local store or artifacts: read `references/workflows/migrate.md`.
- `help` or list available migrations: read `references/workflows/help.md`.

## Versioned migration guides

Apply guides in chronological order from the store's current state to the target version:

- `v0.17` -> `v0.18`: [references/migrations/v0.17-to-v0.18.md](references/migrations/v0.17-to-v0.18.md) — organization, team, and workspace taxonomy (`projects/` -> `workspaces/`, `difflab.yaml` schemaVersion 1 -> 2, `.difflab` symlink repoint, `DIFFLAB_WORKSPACE` -> `DIFFLAB_ORG`).
- `v0.24` -> `v0.25`: [references/migrations/v0.24-to-v0.25.md](references/migrations/v0.24-to-v0.25.md) — artifact metadata from Markdown body bullets and heading prefixes into YAML frontmatter (`title`, `flow`, `status`, `branch`, `issue`, `pr`, provenance, and review/blame/rootcause fields).
- `v0.30` -> `v0.31` (optional): [references/migrations/v0.30-to-v0.31.md](references/migrations/v0.30-to-v0.31.md) — convert legacy `logs.txt` progress logs into sibling UTC ISO-8601 JSONL (`logs.jsonl`) via `difflab migrate --logs` on demand.

## Safety boundaries

- Always take and verify a full timestamped backup of the existing store (`$DIFFLAB_HOME`, for example `cp -a ~/.difflab ~/.difflab-backup-YYMMDD-HHMMSS`) before running any migration command or editing any file. Stop immediately if the backup fails or cannot be verified.
- Never modify files in `~/.difflab` (or `$DIFFLAB_HOME`), `difflab.yaml`, or `.difflab` before presenting a dry-run inventory, creating the verified backup, and getting explicit user confirmation.
- Never skip the backup step, never overwrite or delete an existing backup, and always include the exact rollback command in the report.
- Never rewrite files that already contain valid leading YAML frontmatter, plain Markdown files without legacy metadata bullets, `logs.jsonl`, `rubric.yaml`, `revisions/*.md`, or global flow definitions; only convert legacy `logs.txt` files when the user explicitly opts into `v0.30` -> `v0.31` (`difflab migrate --logs`).
- Preserve original file modification timestamps (`mtime`) and all body prose, headings, callouts, checklists, and per-finding status lines verbatim.
- Keep CLI `difflab migrate` restricted to deterministic taxonomy, manifest, symlink, SQLite, and opt-in progress-log (`--logs`) upgrades; handle Markdown artifact edits through the audited workflow in `references/workflows/migrate.md`.

If CLI setup or store links are broken, invoke [difflab doctor](../difflab-doctor/SKILL.md) before migrating.
