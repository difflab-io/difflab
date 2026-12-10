# Remote Flows: Dispatch, Store Reconstruction, Live Progress, and Attach

- **Status:** proposed
- **Deciders:** Difflab maintainers
- **Date:** 2026-12-09

## Context and Problem Statement

With sandbox workstations, providers, lifecycle, LLM auth, and secrets defined in [ADR 0004](../0004-sandboxes/ADR.md), Difflab needs a clear architecture for **running agent flows remotely** (`difflab flow go <flow> --remote`) with full parity against local execution (`host` or `docker`), live progress visibility in `difflab-web`, and interactive terminal attachment (`difflab sandbox attach`).

## Decision Drivers

- **Local/remote parity:** The same `difflab flow go` command, `.difflab` symlink layout, MCP tools (`project_context`, `scaffold`, `log_append`), and flow definitions (`~/.difflab/flows/*.md`) must work unchanged locally and remotely.
- **Zero stateful streaming infra on Vercel:** `difflab-web` runs on Vercel serverless; flow progress updates must work without WebSocket servers.
- **Strict tenant isolation on remote disk:** Remote sandboxes must only reconstruct the caller's `(organization_id, user_id)` store—never personal or other-org workspaces.
- **Seamless interactive attach:** Developers using Herdr should attach natively without nested Herdr-in-Herdr; `tmux` and plain-terminal users should attach directly over SSH.

## Considered Options

### Axis 1: Flow artifact store reconstruction on remote sandboxes

```mermaid
flowchart LR
  subgraph A["Option 1A (Chosen): Scoped difflab sync"]
    TokA["Scoped token (orgId + userId)"] --> SyncA["difflab sync (SHA-256 delta)"]
    SyncA --> DiskA["VM ~/.difflab + repo/.difflab symlink"]
  end
  subgraph B["Option 1B: Shared Network Filesystem"]
    NFSA["NFS / EFS / GCS FUSE"] --> MountB["Remote mount on VM"]
  end
```

#### Option 1A: Scoped `difflab sync` onto persistent VM disk + standard `difflab init` symlink

##### Pros

- Identical `repo/.difflab -> ~/.difflab/workspaces/<key>/<repoSlug>` symlink as local mode, so agents and MCP tools work unchanged.
- Scoped strictly to `(organization_id, user_id)` with fast SHA-256 delta pulls on subsequent wakes.
- Cloud-agnostic—works on GCE, `ssh-pool`, and custom `webhook`/`script` hosts with zero NFS/FUSE dependencies.

##### Cons

- Requires a background sync heartbeat during flow execution and a final sync on exit.

#### Option 1B: Shared network filesystem (NFS / EFS / GCS FUSE)

##### Pros

- Instant file visibility without explicit sync steps.

##### Cons

- Cloud-specific, fragile POSIX/symlink semantics, and poor latency across regions or self-hosted `ssh-pool` hosts.

---

### Axis 2: Live flow progress in Web UI

```mermaid
flowchart LR
  subgraph A["Option 2A (Chosen): Heartbeat Sync + 304 Polling"]
    VM["VM 15s difflab sync + trap EXIT"] --> Obj["S3 / GCS + Postgres"]
    Obj -->|"If-None-Match (5-10s)"| UI["difflab-web (304 = 0 reads)"]
  end
  subgraph B["Option 2B: Real-Time WebSocket / SSE Streaming"]
    VMB["VM Agent PTY"] --> GW["Stateful Streaming Gateway"]
    GW --> UIB["Web UI Live Terminal"]
  end
```

#### Option 2A: 15-second background `difflab sync` heartbeat (+ `trap EXIT` sync) + `304 If-None-Match` Web UI polling

##### Pros

- Zero WebSocket infrastructure required on Vercel serverless; unchanged artifacts return `304 Not Modified` with zero object-storage reads.
- Persists `FLOW.md`, `PLAN.md`, `REVIEW.md`, and per-step `logs.txt` durably in object storage alongside the rest of [ADR 0003](../0003-namespaces-object-storage-and-sync/ADR.md).

##### Cons

- 5–15 second update lag in the Web UI (mitigated by `difflab sandbox attach` for live terminal interaction).

#### Option 2B: Real-time WebSocket / SSE terminal and log streaming

##### Pros

- Sub-second live output in the browser.

##### Cons

- Requires a stateful streaming gateway outside Vercel serverless; deferred as an additive enhancement (`DIFF-354`).

---

### Axis 3: Interactive terminal attachment

#### Option 3A: Native Herdr remote machine when `mux=herdr`, direct `ssh -t` for `tmux` or plain terminals

##### Pros

- Avoids nested Herdr-in-Herdr while preserving full native Herdr UX and zero-TOFU SSH User CA auth.
- `tmux` users get single-command `ssh -t` attach into `tmux new-session -A -s <session>`.

##### Cons

- Maintains two thin attach branches in `difflab sandbox attach`.

#### Option 3B: Always wrap attach in `ssh -t`

##### Pros

- Single code path.

##### Cons

- Causes nested Herdr-in-Herdr keybinding conflicts when launching from a local Herdr pane.

## Decision Outcome

Chosen options: **1A**, **2A**, and **3A**.

### 1. Remote flow dispatch and sync lifecycle

```mermaid
sequenceDiagram
  participant User
  participant CLI as difflab CLI (dispatchFlowToSandbox)
  participant API as difflab-web /api/sandboxes
  participant VM as Remote Sandbox VM
  participant Obj as S3 / GCS + Postgres

  User->>CLI: difflab flow go autospec -p "..." --remote
  CLI->>API: POST /api/sandboxes/acquire (org, workspace, pubkey, mux, flowRunId)
  API-->>CLI: SandboxHandle (cert, hostPublicKey, mux, needsBootstrap)
  CLI->>CLI: Write cert, known_hosts, ssh/config (0600) + local FLOW.md metadata
  CLI->>VM: Zero-TOFU SSH -> start herdr/tmux session
  opt needsBootstrap == true
    VM->>VM: difflab sandbox bootstrap --instance <name>
  end
  VM->>Obj: Initial difflab sync (scoped orgId + userId)
  VM->>VM: Agent executes /difflab-flow go <flow> (writes FLOW.md, PLAN.md, REVIEW.md, logs.txt)
  loop Every 15s + on trap EXIT
    VM->>Obj: difflab sync (delta upload, sync-only token)
  end
  Note over VM: VM holds no control-plane lifecycle token; routine stop is local idle shutdown
```

### 2. Flow metadata, prompt input, and CLI contract

- **Prompt inputs:** `difflab flow go <flow> [prompt...] [-p [text]]` accepts positional text, `-p "<text>"`, or multi-line stdin (`-p` / `-p -`), building `/difflab-flow go <flow>\n\n<prompt>` for the remote agent.
- **Execution metadata in `FLOW.md`:** `dispatchFlowToSandbox` writes a plain Markdown line (`- **Execution:** remote (<provider>, <instanceName>, mux <herdr|tmux>, session <session>)` or `local (<host|docker>, mux <herdr|tmux>)`) so remote runs render in the Web UI without schema changes.
- **Per-step logging:** `difflab-flow` requires each step to load its handler's verb workflow (`references/workflows/<verb>.md`) and log step/phase transitions via `log_append` against the physical store path (`~/.difflab/workspaces/<key>/<repoSlug>/...`).
- **Interactive attach:** `difflab sandbox attach` refreshes the short-lived SSH User CA cert and `$DIFFLAB_HOME/.difflab/ssh/config`, connecting via Herdr's native remote machine (`mux=herdr`) or `ssh -t` (`mux=tmux`).

### Positive Consequences

- Zero-change compatibility for existing Difflab skills, MCP tools, and `.difflab` store layouts.
- Works on Vercel serverless with zero WebSocket servers and zero NFS mounts.
- Supports both interactive CLI dispatch (`difflab flow go --remote`) and webhook-triggered autonomous dispatch ([ADR 0005](../0005-inbound-webhooks-linear-and-github/ADR.md)).

### Negative Consequences

- Web UI progress updates lag by up to one sync/poll interval (5–15s) until optional streaming (`DIFF-354`) lands.
- Background sync heartbeat depends on valid scoped credentials inside the sandbox.

## References

- [ADR 0003: Unified personal and org namespaces, UUID-scoped object storage, and per-user two-way sync](../0003-namespaces-object-storage-and-sync/ADR.md)
- [ADR 0004: Sandboxes: Workstations, Infra-Agnostic Execution, Lifecycle, LLM Providers, and Secrets](../0004-sandboxes/ADR.md)
- [ADR 0005: Inbound webhooks for Linear, Jira, GitHub, and GitLab events](../0005-inbound-webhooks-linear-and-github/ADR.md)
