# `hooks invoke`

1. Resolve `<name>` matching `^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$` and locate `<hooks-root>/<name>/HOOK.md`, where `<hooks-root>` is `$DIFFLAB_HOME/hooks` when `DIFFLAB_HOME` is set, otherwise `~/.difflab/hooks`. Reject symlinks and path traversal.
2. When `<hooks-root>/<name>/HOOK.md` is absent:
   - For preference hooks (`on-batch-create`, `on-batch-go`, `on-request-worktree`, `on-release-worktree`, `on-remote-delegation`): run [register](register.md) interactively first so the user picks a handler (`default` or custom), or stop and report the missing hook immediately in non-interactive or `--bg` runs.
   - For event hooks (`on-merge`, `on-batch-complete`, and custom event hooks): treat automatic skill invocation as a no-op, or report the missing file and offer `hooks register <name>` when invoked directly by the user.
3. Read `<hooks-root>/<name>/HOOK.md` (supporting both canonical YAML frontmatter hooks and legacy `HOOK.md` files), inspect `## Trigger`, `## Action`, and `## Instructions`, and bind caller inputs into `Receives`.
4. Make sure that the declared `Handler` and `Requires` permissions are supported and authorized in the current session. Ask before running any unauthorized side-effecting step in foreground runs, or block immediately in `--bg` runs.
5. Execute the handler and report the hook path, handler, returned values (`Returns`), and outcome.
