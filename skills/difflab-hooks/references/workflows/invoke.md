# `hooks invoke`

1. Resolve `<name>` matching `^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$` and locate `<hooks-root>/<name>/HOOK.md`, where `<hooks-root>` is `$DIFFLAB_HOME/hooks` when `DIFFLAB_HOME` is set, otherwise `~/.difflab/hooks`. Reject symlinks and path traversal.
2. When `<hooks-root>/<name>/HOOK.md` is absent:
   - During automatic invocation from another skill (`difflab-batch`, `difflab-dispatch`, `difflab-flow`, `pr`): treat both absent preference hooks and absent event hooks as unset (return control cleanly so the calling skill runs its built-in default behavior without blocking).
   - When invoked directly by the user (`hooks invoke <name>`): report the missing file and offer [register](register.md) interactively so the user can configure `default` or a custom handler.
3. Read `<hooks-root>/<name>/HOOK.md` (supporting both canonical YAML frontmatter hooks and legacy `HOOK.md` files), inspect `## Trigger`, `## Action`, and `## Instructions`, and bind caller inputs into `Receives`.
4. Make sure that the declared `Handler` and `Requires` permissions are supported and authorized in the current session. Ask before running any unauthorized side-effecting step in foreground runs, or block immediately in `--bg` runs.
5. Execute the handler and report the hook path, handler, returned values (`Returns`), and outcome.
