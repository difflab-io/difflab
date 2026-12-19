# Workflow: migrate

Follow these steps in order. Do not edit any file until Step 4 receives explicit user confirmation.

## 1. Detect current state (read-only)

1. Resolve `$DIFFLAB_HOME` (default `~/.difflab`) and the active Git repository root if inside a checkout.
2. Check the installed CLI version (`difflab --version`) and run `difflab migrate --check` to detect pending taxonomy, manifest, symlink, or environment migrations.
3. Inspect the store layout under `$DIFFLAB_HOME/workspaces/` (and `$DIFFLAB_HOME/projects/` if present) read-only to identify which versioned guides under `references/migrations/` apply.
4. Read every applicable guide in ascending version order (`v0.17-to-v0.18.md`, then `v0.24-to-v0.25.md`).

## 2. Inspect representative files (read-only)

1. Sample 3 to 5 files per artifact kind (`FLOW.md`, `PLAN.md`, `REVIEW.md`, `BLAME.md`, `ROOTCAUSE.md`) to classify each file into one of three buckets:
   - Needs upgrade (no leading `---` YAML frontmatter, contains recognized legacy `- **Key:** Value` bullets before the first `## ` heading).
   - Already migrated (starts with valid `--- ... ---` YAML frontmatter).
   - Out of scope / untouched (plain Markdown without legacy metadata bullets, `logs.txt`, `rubric.yaml`, `revisions/*.md`, or global `~/.difflab/flows/*.md` definitions).
2. Check for edge cases before editing: unquoted colons (`: `) or hash comments (` #`) in titles, custom user notes in the header preamble, or malformed existing frontmatter.

## 3. Present dry-run plan and confirm backup

Present a concise summary table before modifying anything:

| Guide | Target scope | Files to update | Files untouched | Backup location |
| --- | --- | --- | --- | --- |
| `<from>-to-<to>` | `<workspace / repo / kind>` | `<count>` | `<count>` | `<timestamped backup path>` |

Show at least one concrete before/after diff preview for each artifact kind that will change. Ask the user to confirm:

1. Creating a read-only backup snapshot of the target store directory (for example `~/.difflab-backup-YYMMDD-HHMMSS`).
2. The exact scope to migrate (single repo, single workspace, or all workspaces).

Wait for explicit confirmation. Stop if the user requests dry-run only.

## 4. Apply migration incrementally

1. Run any deterministic CLI taxonomy step first when `v0.17-to-v0.18.md` applies (`difflab migrate`), then verify `difflab migrate --check` reports zero taxonomy findings.
2. Create the confirmed backup copy before editing any Markdown artifact.
3. Upgrade one artifact kind or repository at a time following the exact field mapping tables and quoting rules in the selected guide:
   - Skip files that already have valid YAML frontmatter or have no legacy header metadata bullets.
   - Remove only the migrated header `- **Key:** Value` bullets above the first `## ` heading. Keep all H1 headings, callouts, `## ` sections, checklists, and per-finding bullets verbatim.
   - Quote YAML scalars that contain `: `, ` #`, leading special characters, or template syntax.
   - Restore each updated file's original `atime` and `mtime` immediately after writing so chronological ordering stays intact.
4. Show a concise diff sample after the first batch if the user requested staged review before continuing.

## 5. Verify parity and report

1. Confirm every migrated file parses cleanly with valid YAML frontmatter and zero lost body sections or changed `mtime`.
2. Re-run detection from Step 2 and confirm zero eligible legacy artifacts remain in the selected scope (idempotency check).
3. Run `difflab migrate --check` and, when local SQLite or remote sync is in use, verify local backfill / `difflab sync --dry-run` produces matching titles, statuses, branches, PR URLs, and issue keys.
4. Report exact counts (`migrated`, `already-frontmatter`, `untouched`), backup path, verification command results, and any files skipped for manual inspection.
