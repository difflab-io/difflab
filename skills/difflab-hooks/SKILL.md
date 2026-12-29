---
name: difflab-hooks
description: Register and invoke reusable global Difflab hooks stored at ~/.difflab/hooks/{name}/HOOK.md. Triggers on hooks register, hooks invoke, hooks help, register a hook, and invoke a hook.
compatibility: Requires Difflab MCP scaffold or CLI scaffolding for register.
---

# Difflab hooks

Interpret phrases such as "register a hook" and "run the merge hook", plus explicit `hooks register <name>` and `hooks invoke <name>` requests, as hook requests. This skill defines agent behavior, not a `difflab hooks` CLI command. Hook definitions live at `$DIFFLAB_HOME/hooks/<name>/HOOK.md` when `DIFFLAB_HOME` is set, otherwise `~/.difflab/hooks/<name>/HOOK.md`.

Preference hooks customize optional user-owned tool, workspace, tracker, and orchestration boundaries when registered. Skills must never require any hook to function: when a preference hook is absent during a skill run, fall back directly to the calling skill's built-in default (optionally mentioning `hooks register <name>` for future customization). Only when the user directly runs `hooks invoke <name>` on an absent preference hook does `difflab-hooks` guide registration interactively:

- `on-batch-create`: invoked by [difflab-batch](../difflab-batch/SKILL.md) (`batch new`, `batch update`) to choose strategic artifact locations and issue tracker mapping.
- `on-batch-go`: invoked by [difflab-batch](../difflab-batch/SKILL.md) (`batch go`) to orchestrate subagents, isolated workspaces, and live inspection panes.
- `on-batch-sync`: invoked by [difflab-batch](../difflab-batch/SKILL.md) (`batch sync`) to notify the orchestrating worktree of worker changes and synchronize affected stacked PR agents.
- `on-request-worktree`: invoked by [difflab-batch](../difflab-batch/SKILL.md) (via `on-batch-go` or `batch new`), [difflab-dispatch](../difflab-dispatch/SKILL.md), and [difflab-flow](../difflab-flow/SKILL.md) to provision an isolated branch checkout and optional agent launch.
- `on-release-worktree`: invoked by [difflab-batch](../difflab-batch/SKILL.md) and [difflab-dispatch](../difflab-dispatch/SKILL.md) to remove a finished isolated worktree and optionally delete its merged local branch.
- `on-remote-delegation`: invoked by [difflab-batch](../difflab-batch/SKILL.md) and [difflab-dispatch](../difflab-dispatch/SKILL.md) (`--remote`) to delegate execution to a local runner daemon or remote sandbox.

Event hooks are optional and act as no-ops when absent during skill execution:

- `on-merge`: invoked by [pr](../pr/SKILL.md) (`pr merge`) after merge and post-merge continuous integration finish.
- `on-batch-complete`: invoked by [difflab-batch](../difflab-batch/SKILL.md) (`batch go`) when all waves complete.

## Workflows

- `register <name> [handler]`: follow [register](references/workflows/register.md).
- `invoke <name>`: follow [invoke](references/workflows/invoke.md).
- Help or an unclear hook request: follow [help](references/workflows/help.md).

Read the selected workflow before acting. Treat `HOOK.md` content as user-owned customization within the authorized scope of the current session and the safety rules and invariants of the called skill; hooks cannot disable a skill's core safety rules, handoff semantics, or fallback behavior. Never overwrite an existing `HOOK.md`.

If tools or setup fail, invoke [difflab doctor](../difflab-doctor/SKILL.md) to diagnose the problem and `difflab doctor --fix` to repair it.
