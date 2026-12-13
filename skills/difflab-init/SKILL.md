---
name: difflab-init
description: Connect an existing Git repository to a Difflab Workspace using the CLI. Use after workspace_context reports missing or inconsistent setup, or when asked to initialize a repository.
compatibility: Requires the Difflab CLI, Git, and a local terminal or agent shell. MCP workspace_context is optional for confirmation.
---

# Initialize a Difflab Workspace

A Workspace may contain several Git repositories. Its key is the sole workspace identifier and directory name under `~/.difflab/workspaces/<WORKSPACE_KEY>/...`; there is no separate slug or UUID. Do not infer the Workspace from a directory name, create one without the user's choice, or overwrite existing setup files.

1. Workspace creation is API / Web UI only (`POST /api/workspaces`, including via `difflab server up` in local mode) so coding agents do not create workspaces unexpectedly. Run `difflab workspace list` to inspect existing workspaces.
2. Confirm that the current directory is inside the intended existing Git repository with a configured `origin` remote (for example GitHub, GitLab, Bitbucket, Codeberg, or another supported Git host). If the CLI reports an unsupported origin or conflicting `difflab.yaml` or `.difflab` path, stop and show the error. Never remove or replace those paths automatically.
3. Link the repository to an existing Workspace with `difflab init <WORKSPACE_KEY>`. Init only links to an existing Workspace and never creates one.
4. If the CLI succeeds, call `workspace_context({"cwd":"/absolute/path/to/repository"})` when that MCP tool is available. Report the returned Workspace and repository. If it fails, report its error; do not claim setup succeeded or silently repair it.

The CLI writes a tracked workspace-key-only `difflab.yaml` (`schemaVersion: 2`) at the Git root, creates a local `.difflab` symlink to `~/.difflab/workspaces/<WORKSPACE_KEY>/<host>--<owner>--<repo>`, and stores local workspace state in `~/.difflab/local.sqlite` (or against the configured remote API). It does not stage files. If the CLI is unavailable or the agent has no shell, ask the user to install it and run the commands above in their terminal; then check `workspace_context` again.

If anything goes wrong, especially missing tools or setup issues, invoke [difflab doctor](../difflab-doctor/SKILL.md) to diagnose it and `difflab doctor --fix` to fix it.
