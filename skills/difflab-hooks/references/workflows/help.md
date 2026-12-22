# Difflab hooks help

Examples:

- "Register an `on-batch-create` hook to store ADRs in `docs/adr/` and sync issues to Linear" -> scaffold `~/.difflab/hooks/on-batch-create/HOOK.md`.
- "Hooks register `on-batch-go`" -> inspect active harness and multiplexer choices alongside `default`, confirm, and scaffold `~/.difflab/hooks/on-batch-go/HOOK.md`.
- "Register an `on-merge` hook to run `flow go autoreview`" -> scaffold `~/.difflab/hooks/on-merge/HOOK.md`.
- "Hooks invoke `on-request-worktree`" -> read `~/.difflab/hooks/on-request-worktree/HOOK.md` and execute its handler within authorized permissions.

Safety rules: reject symlinks and unsafe hook names, never overwrite an existing `HOOK.md`, treat absent event hooks (`on-merge`, `on-batch-complete`) as no-ops during skill runs, and prompt interactively (or block in `--bg` and background runs) when a preference hook (`on-batch-create`, `on-batch-go`, `on-request-worktree`, `on-release-worktree`, `on-remote-delegation`) is unset.

Dry-run request: show `~/.difflab/hooks/<name>/HOOK.md` and the intended `scaffold` or handler call without writing files or running commands.
