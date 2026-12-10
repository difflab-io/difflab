# Cloud-agnostic `mise.toml` workstations, declarative `SandboxProvider` backends, and user-selectable mux sessions

- **Status:** proposed
- **Deciders:** Difflab maintainers
- **Date:** 2026-12-09

## Context and Problem Statement

Difflab needs reproducible workstations ("devenvs") across local machines, hosted GCE VMs, and self-hosted clouds without forcing self-hosters to fork `difflab-web`. [ADR 0001](../0001-self-contained-web-vs-composable-containers/ADR.md) left the remote runner contract undefined.

We must decouple three layers:

1. **Workstation setup:** Org `mise.toml` (and optional `fnox.toml`) + mandatory base tools.
2. **Compute lifecycle:** Provisioning or connecting to SSH-reachable hosts (`SandboxProvider`).
3. **Session multiplexing:** User-selected `herdr` or `tmux` for every flow and SSH attach.

## Decision Drivers

- **Cloud-agnostic workstation:** Org `mise.toml` + optional `fnox.toml` (secret references only) merged opaquely with mandatory base tools (`difflab`, `diffbook`, `diffwiki`, `fnox`, `tmux`, `zinit`, `herdrcore`, `starship` with instance name).
- **Zero-fork remote providers:** Swap `gce`, `ssh-pool`, `webhook`, or `script` purely via declarative config.
- **Orthogonal mux:** Users pick `herdr` or `tmux` independently of compute.
- **Simple v1, extensible later:** One persistent sandbox per organization in v1 (GCE idle auto-shutdown) managed via a dedicated **Sandboxes** app (`/<org>/sandboxes`) and an **Org Vault** (KMS / AES-256-GCM encrypted secrets, write-only API), with an opaque `acquire` API and schema (`user_id` nullable) ready for future per-user or ephemeral sandboxes.
- **Local parity:** Containerless host or persistent local Docker (`~` mounted) on developer machines.

## Considered Options

### Option A: Decoupled `difflab sandbox bootstrap` + declarative `SandboxProvider` + user-selectable `MuxBackend`

```mermaid
flowchart LR
  Setup["1. Workstation Setup (difflab sandbox bootstrap + org mise.toml + fnox)"] --> Compute["2. Compute Provider (gce | ssh-pool | webhook | script)"]
  Compute --> Mux["3. User Mux (herdr | tmux)"]
```

#### Pros

- Zero-fork self-hosting: swap `gce`, `ssh-pool`, `webhook`, or `script` in config.
- `herdr` and `tmux` work on every local and remote compute backend.
- Vercel `difflab-web` delegates to hosted `difflab-io` GCE via the built-in `webhook` hook.
- Persistent v1 stays simple while `acquire` + `sandboxes`/`sandbox_sessions` stay ephemeral-ready.

#### Cons

- First-boot `mise install` adds cold-start latency unless base images pre-warm tools.
- Requires maintaining two thin `MuxAdapter`s (`herdr` and `tmux`) and the `webhook`/`script` JSON contract.

### Option B: Cloud-coupled provisioning or per-org custom Dockerfiles

#### Pros

- Pre-baked Docker images start fast once cached.

#### Cons

- Locks self-hosters to one cloud or requires container build pipelines and registry hosting per tool tweak.
- Breaks containerless local execution.

### Option C: Bundle mux into compute providers or expose raw VM lifecycle to users

#### Pros

- Fewer abstractions in v1.

#### Cons

- Blocks using `herdr` remotely or `tmux` locally.
- Couples CLI and webhooks to VM internals, making future ephemeral sandboxes a breaking change.

## Decision Outcome

Chosen option: **Option A**.

### 1. System component overview

```mermaid
flowchart TD
  subgraph Laptop["Developer Laptop"]
    CLI["difflab CLI + Local Herdr / SSH"]
  end

  subgraph ControlPlane["difflab-web (Control Plane)"]
    API["/api/sandboxes/* + SSH User CA"]
    DB["PostgreSQL (configs, sandboxes, artifacts)"]
    Obj["S3 / GCS (FLOW.md, logs.txt)"]
    API --> DB
  end

  subgraph Infra["Compute Backend (Declarative Config)"]
    Prov["gce | ssh-pool | webhook | script"]
  end

  subgraph Sandbox["Remote Sandbox Host / VM"]
    Boot["mise + fnox + mandatory base tools"]
    Mux["herdr or tmux (agent flow)"]
    Sync["difflab sync --watch"]
    Boot --> Mux
    Mux --> Sync
  end

  CLI -->|"1. HTTPS: acquire + JWT + pubkey"| API
  API -->|"2. Provision or connect"| Prov
  Prov -->|"3. Start / bootstrap"| Sandbox
  CLI -->|"4. Zero-TOFU SSH (15-60m cert)"| Mux
  Sync -->|"5. Presigned PUT / sync"| Obj
```

### 2. Local vs. Remote wiring

```mermaid
flowchart TD
  Cmd["difflab flow go FLOW"] --> Flag{"--remote flag?"}

  Flag -->|"No (Local, offline-capable)"| LocalMode{"Local mode?"}
  LocalMode -->|"host (default)"| HostMux["Run directly in local herdr or tmux"]
  LocalMode -->|"docker"| LocalDoc["Start/reuse local Docker (~ mounted) + bootstrap"]
  LocalDoc --> DocMux["docker exec into container herdr or tmux"]
  HostMux --> LocalDisk["Writes .difflab/ on disk (optional difflab sync)"]
  DocMux --> LocalDisk

  Flag -->|"Yes (Remote)"| Acquire["POST /api/sandboxes/acquire (JWT + pubkey + mux)"]
  Acquire --> Prov["SandboxProvider: gce | ssh-pool | webhook | script"]
  Prov --> RemoteBox["Start/reuse VM/host + difflab sandbox bootstrap"]
  RemoteBox --> RemoteMux["Zero-TOFU SSH -> launch in remote herdr or tmux"]
  RemoteMux --> RemoteSync["difflab sync --watch -> S3/GCS + Postgres"]
```

- **Local mode** never calls `difflab-web`, never provisions cloud infra, and never uses SSH CA—it runs directly on your host or in a local persistent Docker container mounting `~`.
- **Remote mode** always goes through `POST /api/sandboxes/acquire` -> `SandboxProvider` -> SSH User CA -> remote `herdr`/`tmux` + `difflab sync`.

### 3. SSH User CA and remote flow launch

```mermaid
flowchart TD
  Boot["Bootstrap: install CA pubkey + save hostPublicKey"] --> Cmd["1. CLI: difflab flow go --remote"]
  Cmd --> Req["2. POST /api/sandboxes/acquire (JWT + clientPublicKey)"]
  Req --> Start["3. Provider starts/reuses VM + ensures mux"]
  Start --> Sign["4. difflab-web signs 15-60m SSH User CA cert"]
  Sign --> Handle["5. Return SandboxHandle (cert + hostPublicKey + mux)"]
  Handle --> Launch["6. Zero-TOFU SSH -> launch flow in herdr/tmux"]
  Launch --> Attach["7. CLI: difflab sandbox attach SESSION"]
```

- Private keys never leave the laptop; the CA private key never leaves `difflab-web`.
- **Attach paths (`difflab sandbox attach`):** When `mux=herdr` and local Herdr is installed, refresh the short-lived SSH cert + `~/.difflab/ssh/config` host entry and connect via **Herdr's native remote machine** (avoiding nested Herdr-in-Herdr); for `tmux` or plain terminals, exec `ssh -t` directly into the remote mux session.
- Restricted `ssh-pool` hosts that cannot edit `sshd_config` may fall back to `authorized_keys` (or GCP OS Login on GCE).

### 4. Store reconstruction, flow progress, and live Web UI updates (v1)

```mermaid
flowchart TD
  Token["1. Scoped token (orgId + userId only)"] --> Pull["2. difflab sync pulls orgs/orgUuid/.../users/userUuid/*"]
  Pull --> Disk["3. Writes ~/.difflab/workspaces/KEY/repoSlug/ on VM disk"]
  Disk --> Link["4. difflab init symlinks repo/.difflab -> ~/.difflab/..."]
  Link --> Agent["5. Agent updates FLOW.md & logs.txt"]
  Agent --> Watch["6. difflab sync --watch (+ sync on exit) -> S3/GCS + Postgres"]
  Watch --> Poll["7. Web UI polls every 5-10s (If-None-Match)"]
  Poll --> Diff{"8. Hash changed?"}
  Diff -->|"No"| Skip["304 Not Modified (0 S3 reads)"]
  Diff -->|"Yes"| Fetch["Fetch FLOW.md / logs.txt & refresh"]
```

- **No remote filesystem mount (NFS/FUSE):** Remote sandboxes reconstruct `~/.difflab` onto the VM's persistent disk via `difflab sync` using a token scoped strictly to `(organization_id, user_id)`—never pulling personal or other-org workspaces. Subsequent wakes only pull SHA-256 deltas.
- **Identical repo layout:** `difflab init` creates the same `repo/.difflab -> ~/.difflab/workspaces/<key>/<repoSlug>` symlink as local mode, so agents and MCP tools work unchanged.
- **Local Docker difference:** Local Docker mounts host `~` directly, so host `~/.difflab` is already present without syncing.
- **Flow execution metadata:** `difflab flow go` records a plain Markdown metadata line in `FLOW.md` (e.g., `- **Execution:** remote (<provider>, <instanceName>, mux <herdr|tmux>, session <session>)` or `local (<host|docker>, mux <herdr|tmux>)`) so remote runs are visible directly in the Web UI and synced files without schema changes.
- **Live terminal:** Handled locally by `difflab sandbox attach`; Web UI uses `304` polling so zero WebSocket infrastructure is needed on Vercel serverless.

### 5. Data model and storage split

```mermaid
erDiagram
  organizations ||--o{ workstation_configs : defines
  workspaces ||--o{ workstation_configs : overrides_future
  organizations ||--o{ sandboxes : owns_rls
  users ||--o{ sandboxes : assigned_v1
  sandboxes ||--o{ sandbox_sessions : runs
  workspaces ||--o{ sandbox_sessions : scopes
  users ||--o{ sandbox_sessions : launches
  organizations ||--o{ org_vault_secrets : stores_optional

  workstation_configs {
    uuid id PK
    uuid organization_id FK
    uuid workspace_id FK "nullable; null = org default"
    text mise_toml
    text fnox_toml "nullable; secret references only"
    text sha256
    uuid updated_by_user_id FK
  }
  sandboxes {
    uuid id PK
    uuid organization_id FK
    uuid user_id FK "set in v1; nullable for future ephemeral"
    text provider_kind "gce, ssh-pool, webhook, or script"
    text external_id
    text instance_name "shown in starship prompt"
    text status "provisioning, bootstrapping, ready, stopped, terminated"
    text ssh_host
    int ssh_port
    text ssh_user
    text host_public_key
    text mise_config_sha256
    timestamp last_active_at
  }
  sandbox_sessions {
    uuid id PK
    uuid sandbox_id FK
    uuid organization_id FK
    uuid workspace_id FK
    uuid user_id FK
    text mux_backend "herdr or tmux"
    text mux_session_name
    text flow_run_id "nullable"
    text status "active or ended"
  }
  org_vault_secrets {
    uuid id PK
    uuid organization_id FK
    uuid team_id FK "nullable; future team override"
    text key "UPPER_SNAKE_CASE"
    text ciphertext "AES-256-GCM; plaintext never returned"
    text kms_key_ref "nullable"
    uuid updated_by_user_id FK
  }
```

- **PostgreSQL (`libs/difflab-db`):** `workstation_configs`, `sandboxes`, `sandbox_sessions`, and optional `org_vault_secrets` (all `organization_id` RLS), plus `users.preferred_mux_backend`.
- **Deployment env / secret store (outside DB):** `DIFFLAB_SANDBOX_PROVIDER`, cloud credentials, `ssh-pool` hosts, `webhook` secrets, and the SSH User CA private key.
- **Local mode (`local.sqlite`):** Stores only local mux preference.

### 6. Interfaces and declarative config

```ts
type MuxBackend = 'herdr' | 'tmux'

interface SandboxAcquireInput {
  orgId: string
  workspaceKey: string
  userId: string
  instanceName: string
  mergedMiseToml: string
  muxBackend: MuxBackend
  clientPublicKey: string
  flowRunId?: string
}

interface SandboxHandle {
  sandboxId: string
  instanceName: string
  transport: {
    kind: 'ssh'
    host: string
    port: number
    user: string
    hostPublicKey: string
    signedUserCert: string
    proxyCommand?: string
  }
  mux: { backend: MuxBackend; session: string; attachCommand: string }
  status: 'ready' | 'bootstrapping'
}

interface SandboxProvider {
  readonly kind: 'gce' | 'ssh-pool' | 'webhook' | 'script'
  acquire(input: SandboxAcquireInput): Promise<SandboxHandle>
  status(sandboxId: string): Promise<'ready' | 'stopped' | 'missing'>
  release(sandboxId: string): Promise<void>
}
```

```toml
# Org UI-editable workstation_configs.mise_toml (no plaintext secrets; base tools merged opaquely)
[tools]
agy = "latest"
node = "22"
```

```toml
# Deployment-level provider config (or DIFFLAB_SANDBOX_* env vars)
[sandbox]
provider = "gce" # gce | ssh-pool | webhook | script
default_mux = "herdr" # herdr | tmux

[sandbox.gce]
project = "difflab-prod"
zone = "us-central1-a"
idle_shutdown_minutes = 30

[sandbox.ssh_pool]
hosts = ["dev-box-1.tailnet.ts.net"]
user = "difflab"

[sandbox.webhook]
url = "https://sandbox-runner.internal" # POST /acquire, GET /status/:id, POST /release
signing_secret_env = "DIFFLAB_SANDBOX_WEBHOOK_SECRET"

[sandbox.script]
command = "/usr/local/bin/my-sandbox-hook" # JSON stdin -> JSON stdout
```

### 7. Control-plane API, shutdown ownership, sessions, and secrets

All control-plane routes live under `/api/sandboxes/*`, enforce authentication and org membership, and map database rows through dedicated DTO mappers (`workstationConfigDTO`, `vaultSecretMetaDTO`).

| Endpoint | Allowed callers | Purpose and lifecycle ownership |
| --- | --- | --- |
| `POST /api/sandboxes/acquire` | Authenticated org member | Provision or wake the caller's sandbox (`findUserSandbox`), sign a 15–60m least-privilege SSH User CA cert (`permit-pty`, `permit-user-rc`, `permit-port-forwarding`; no X11 or agent forwarding), and create an `active` `sandbox_sessions` row. |
| `GET /api/sandboxes/:id/status` | Sandbox owner, org admin, or runner | Return live host status (`provisioning`, `bootstrapping`, `ready`, `stopped`, `terminated`) and active session count. |
| `POST /api/sandboxes/:id/release` | Sandbox process manager / runner token, sandbox owner, or org admin | Stop or release a sandbox. Routine stops are initiated by the VM idle watchdog or process manager—not arbitrary org members. |
| `GET /api/sandboxes/:id/sessions` | Sandbox owner, org admin, or runner | List `active` and `ended` `sandbox_sessions` for the sandbox so CLI attach and Web UI can display running flows. |
| `POST /api/sandboxes/:id/sessions/:sessionId/end` | Sandbox process manager / `trap EXIT` hook, session owner, or org admin | Mark a `sandbox_sessions` row `ended` with `ended_at` when a flow exits. |
| `GET /api/sandboxes/workstations/:orgSlug` | Authenticated org member | Fetch the org `mise.toml`, `fnox.toml`, and `sha256` (no plaintext secrets). |
| `PUT /api/sandboxes/workstations/:orgSlug` | Org `owner` or `admin` only | Update org `mise.toml` / `fnox.toml`, recompute `sha256`, and trigger convergence (`difflab sandbox bootstrap`) on next `acquire` when a sandbox's `mise_config_sha256` mismatches. |
| `GET/PUT/DELETE /api/sandboxes/vault/:orgSlug` | Org `owner` or `admin` only (optional) | Write-only metadata list, encrypt-and-store, and delete for `org_vault_secrets`; plaintext values are never returned over HTTP. |

#### Secrets and vault strategy

- **OAuth and App integrations:** GitHub, issue trackers (Linear/Jira), and MCP servers authenticate via OAuth or GitHub App installation tokens rather than static secrets.
- **Org/Team Vault (`org_vault_secrets` + `fnox`):** Required for customer cloud environments (AWS, GCP, Azure, Vercel) and BYO LLM provider keys (OpenRouter, Anthropic, OpenAI). Secrets are write-only and encrypted at rest via AES-256-GCM with a mandatory `DIFFLAB_ENCRYPTION_KEY` or KMS key (never a hardcoded fallback, and platform LLM keys are never shared across tenants). A dedicated Vault UI and optional `team_id` overrides follow up on the existing write-only API.

#### Shutdown and process-manager boundary

```mermaid
flowchart LR
  Idle["VM idle watchdog (30m)"] -->|"signed runner token"| Release["POST /api/sandboxes/:id/release"]
  Exit["Flow trap EXIT / process manager"] -->|"scoped token"| EndSess["POST /api/sandboxes/:id/sessions/:sessionId/end"]
  Admin["Sandbox owner / Org admin"] -->|"explicit force stop"| Release
  Release --> Provider["SandboxProvider.release() -> stop VM"]
```

- Regular org members cannot stop another user's sandbox. Routine shutdown is driven by the VM's idle watchdog (default 30 minutes on GCE) or the sandbox process manager reporting session exit, with explicit `release` restricted to the sandbox owner, org admins, or the authenticated runner.

### Positive Consequences

- Zero-fork self-hosting across any cloud (`ssh-pool`, `webhook`, `script`, `gce`).
- Consistent `herdr` or `tmux` UX locally and remotely.
- `difflab flow --remote`, CLI attach, Web UI, and [ADR 0005](../0005-inbound-webhooks-linear-and-github/ADR.md) webhooks share one `SandboxHandle` contract.
- Ephemeral task-scoped sandboxes drop in later without breaking callers or schema.

### Negative Consequences

- Requires maintaining `difflab sandbox bootstrap`, two `MuxAdapter`s, a GCE base image, and an idle watchdog.
- Requires securing the SSH User CA private key and host network reachability.

### Repository ownership boundary

- **`difflab` (OSS):** `difflab sandbox bootstrap`, PostgreSQL schema, SSH User CA, `MuxAdapter` (`herdr` | `tmux`), CLI (`difflab flow --remote`, `difflab sandbox attach`), and declarative `SandboxProvider` (`ssh-pool`, `webhook`, `script`, plus the `SandboxProvider` interface).
- **`openbase` (`libs/components/gcp/vm.go`, `DIFF-352`):** Generic GCP VM base image recipe and GCE VM provisioning Pulumi primitives (`mise.toml`, `fnox`, SSH CA pubkey, idle auto-shutdown).
- **`difflab-io` (hosted SaaS):** Instantiates the `openbase` GCE sandbox component in `infra/` and runs the hosted `gce` sandbox provider (wired to `difflab-web` via the `webhook` provider or injected `SandboxProvider` per [ADR 0001](../0001-self-contained-web-vs-composable-containers/ADR.md)).

### Open Unknowns

- Private-VPC reachability (public IP, GCP IAP tunnel, Tailscale, or bastion `ProxyCommand`).
- Idle-shutdown signal and default timeout on GCE VMs.
- Workspace-level `mise.toml` merge precedence when added later.
- Future workstation extensions via `difflab sandbox bootstrap` (e.g., optional dotfiles/preconfigured `nvim` bundle and headless `lgtm`).

## Decision History

- **2026-12-09 (clarification):** Extended ADR 0004 with Section 7 specifying the `/api/sandboxes/*` control-plane API contract, caller authorization boundaries, sandbox process-manager/idle-watchdog shutdown ownership, `sandbox_sessions` lifecycle endpoints, `mise_config_sha256` mismatch convergence, least-privilege SSH cert extensions, and the OAuth/BYO-first vs. optional write-only Org Vault secrets model.

## References

- [ADR 0001: Self-contained `difflab-web` with injected execution adapters](../0001-self-contained-web-vs-composable-containers/ADR.md)
- [ADR 0002: Organization, Team, and Workspace taxonomy](../0002-org-team-workspace-taxonomy/ADR.md)
- [ADR 0003: Unified personal and org namespaces, UUID-scoped object storage, and per-user two-way sync](../0003-namespaces-object-storage-and-sync/ADR.md)
- [ADR 0005: Inbound webhooks for Linear, Jira, GitHub, and GitLab events](../0005-inbound-webhooks-linear-and-github/ADR.md)
