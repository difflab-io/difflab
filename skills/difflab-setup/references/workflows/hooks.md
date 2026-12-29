# Configure Agent and Mux Hooks

1. Run `difflab setup` to inspect existing hooks under `$DIFFLAB_HOME/hooks/` and detected `herdr`, `tmux`, `agy`, `claude`, `codex`, `opencode`, and `pi` binaries.
2. Ask the user to choose:
   - Multiplexer: `herdr` or `tmux`.
   - Coding harness: `agy`, `claude`, `codex`, `opencode`, `pi`, or `auto`.
3. Explain that `difflab setup --install --hooks` generates canonical `HOOK.md` files for all six preference hooks:
   - `on-request-worktree`: creates isolated worktrees in `difflab-flows` using the selected mux.
   - `on-release-worktree`: removes finished isolated worktrees using the selected mux.
   - `on-remote-delegation`: dispatches delegated flows with the selected mux and harness.
   - `on-batch-create`: sets default local artifact storage and issue tracker sync boundaries for `difflab-batch new`.
   - `on-batch-go`: orchestrates parallel wave execution and live inspection panes for `difflab-batch go`.
   - `on-batch-sync`: notifies the orchestrating worktree of worker changes and coordinates stacked PR updates for `difflab-batch sync`.
4. Wait for user confirmation. Add `--force` only if the user wants to overwrite existing `HOOK.md` files.
5. Run `difflab setup --install --mux <mux> --agent <agent> --hooks` (plus `--force` if approved).
6. Run `difflab setup` again to confirm hooks report `[ok]`.
