# Guided Workstation Setup

1. Run `difflab setup` to inspect prerequisites, templates, `config.yaml`, default flows, hooks, and detected mux and agent tools.
2. Show the report summary to the user. Stop and explain any missing required tools (`git`, `bun >= 1.4.2`, `npx`, `gh` or `glab`).
3. Ask the user to confirm their preferred settings:
   - Multiplexer: `herdr` (default) or `tmux`.
   - Coding harness: `agy`, `claude`, `codex`, `opencode`, `pi`, or `auto`.
   - Local runner concurrency limit (default `2`).
   - Base checkouts directory for Difflab-owned repository clones (default `~/.difflab/checkouts`).
   - Whether to install default `autoreview` and `autoaddress` flows and generated hooks.
4. Show the exact `difflab setup --install ...` command you plan to run and wait for approval.
5. Run:

```sh
difflab setup --install --mux <mux> --agent <agent> --max-concurrency <n> --projects-dir <dir> --flows --hooks
```

6. Add `--force` only if the user asked to overwrite existing customized flows or hooks.
7. Run bare `difflab setup` again to confirm the machine reports ready.
8. Tell the user how to start the local runner daemon (`difflab sandbox up -d`) and attach to runs (`herdr session attach difflab-flows` or `tmux new-session -A -s difflab-flows`).
