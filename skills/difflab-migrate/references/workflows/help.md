# Difflab migrate help

Use `difflab-migrate` to audit and upgrade local Difflab stores across versions without opaque bulk file rewrites.

## Available versioned guides

| Guide | Covers |
| --- | --- |
| `references/migrations/v0.17-to-v0.18.md` | Organization, team, and workspace taxonomy (`projects/` -> `workspaces/`, `difflab.yaml` v1 -> v2, `.difflab` symlink repoint, `DIFFLAB_WORKSPACE` -> `DIFFLAB_ORG`, cloud `--push --map`). |
| `references/migrations/v0.24-to-v0.25.md` | Artifact metadata from Markdown body bullets (`- **Key:** Value`) and heading prefixes into YAML frontmatter (`title`, `flow`, `status`, `branch`, `issue`, `pr`, provenance, review/blame/rootcause fields). |

## Example requests

- "Check what Difflab migrations are needed in this store" (dry-run inspection only)
- "Migrate my local Difflab artifacts from v0.24 to v0.25 for this repo"
- "Walk me through the v0.17 to v0.18 workspace taxonomy upgrade"
