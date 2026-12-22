---
name: difflab-setup
description: Configure Difflab machine prerequisites, runner preferences, bundled default flows, and coding agent hooks. Use when asked to run difflab setup, install default autoreview or autoaddress flows, or configure herdr, tmux, agy, claude, codex, opencode, or pi hooks.
---

# Difflab Setup

Configure a developer workstation for local and remote Difflab flows. Inspect first, ask for preferences, confirm before writing, then run `difflab setup --install`.

## Arguments

- Bare invocation or `setup`: run full guided workstation setup. Follow `references/workflows/setup.md`.
- `flows`: install or update default `autoreview` and `autoaddress` flows. Follow `references/workflows/flows.md`.
- `hooks`: configure the five preference hooks (`on-request-worktree`, `on-release-worktree`, `on-remote-delegation`, `on-batch-create`, `on-batch-go`) for the user's mux and agent. Follow `references/workflows/hooks.md`.
- `--force`: pass `--force` to `difflab setup --install` only after the user explicitly approves overwriting existing customized flows or hooks.

## Safety Boundaries

- Always run bare `difflab setup` first to inspect machine state without mutating disk.
- Never overwrite existing flows, hooks, or `config.yaml` without explicit user confirmation.
- Never invent tool names. Only offer supported multiplexers (`herdr`, `tmux`) and coding harnesses (`agy`, `claude`, `codex`, `opencode`, `pi`, `auto`).
- Delegate all file generation to `difflab setup --install` instead of hand-writing YAML or `HOOK.md` boilerplate.
