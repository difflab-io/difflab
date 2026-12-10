# Sandboxes: Workstations, Infra-Agnostic Execution, Lifecycle, LLM Providers, and Secrets

- **Status:** proposed
- **Deciders:** Difflab maintainers
- **Date:** 2026-12-09

## Context and Problem Statement

Difflab needs reproducible remote and local sandboxes ("devenvs") that run autonomous coding-agent flows across developer laptops, hosted cloud VMs, and self-hosted infrastructure without forcing self-hosters to fork `difflab-web`. [ADR 0001](../0001-self-contained-web-vs-composable-containers/ADR.md) deferred the remote execution contract.

A complete sandbox design must resolve five coupled axes:

1. **Defining the sandbox environment** (base image, OS/architecture, tools, and config convergence).
2. **Infra-agnostic architecture** (compute provider abstraction, multiplexer orthogonality, and local/remote parity).
3. **Sandbox lifecycle management** (persistent vs. ephemeral hosts, SSH transport, session tracking, and shutdown ownership).
4. **Connecting LLM providers** (BYO credentials vs. managed SaaS proxy vs. local models).
5. **Credentials and secret management** (OAuth/Apps + external `fnox` secret stores + temporary env-injected OpenRouter key in v1 vs. custom DB vault).

## Decision Drivers

- **Zero-fork self-hosting and local-machine parity:** Treat every developer's local machine (running flows inside a dedicated Herdr session named `difflab`, or local Docker / `tmux`) and remote compute backends (`gce`, `ssh-pool`, `webhook`, `script`) as sandboxes under one unified model, swapping remote backends purely via declarative config.
- **Reproducible environments:** Organizations declare tools in `mise.toml` (and secret references in `fnox.toml`) layered opaquely on top of mandatory Difflab base tools (`difflab`, `diffbook`, `diffwiki`, `fnox`, `tmux`, `zinit`, `herdrcore`, `starship`).
- **Orthogonal mux and local parity:** Users choose `herdr` or `tmux` independently of compute, with identical `.difflab` store semantics locally (`host` or `docker`) and remotely.
- **Least-privilege security:** Short-lived zero-TOFU SSH User CA certificates, per-user sandbox isolation, zero control-plane lifecycle tokens on sandboxes (owner/admin-only kill-switch + local idle shutdown), and no custom plaintext/DB secret vault in Postgres.
- **Simple v1, extensible later:** Start with persistent user/org sandboxes, provider-managed base images, and deployment-injected OpenRouter credentials (`OPENROUTER_API_KEY` via GCP Secret Manager / env) while keeping the `acquire` contract and schema ready for ephemeral task VMs, curated image presets, and OAuth + OpenRouter PKCE / Provisioning API + `fnox` (`DIFF-360`).

## Considered Options

### Axis 1: Defining the sandbox environment

```mermaid
flowchart LR
  subgraph A["Option 1A (Chosen): Layered mise.toml"]
    BaseA["Provider Base Image (Debian 12 amd64)"] --> PlatA["Difflab Base Layer (utils/misex + mandatory tools)"]
    PlatA --> OrgA["Org mise.toml + fnox.toml (sha256 tracked)"]
  end
  subgraph B["Option 1B: Custom Org Images"]
    DockB["Org Dockerfile / Packer"] --> RegB["Registry Build Pipeline"]
    RegB --> PullB["VM / Container Pull"]
  end
```

#### Option 1A: Provider-managed base image + declarative org `mise.toml` + `mise_config_sha256` convergence

##### Pros

- Zero image-registry or build-pipeline burden for organizations; OS security patches roll out at the provider layer.
- `utils/misex` merges mandatory platform env/tools ahead of org `mise.toml`, and `mise_config_sha256` detects drift to re-run `difflab sandbox bootstrap` on next `acquire`.
- Extensible via curated starter `mise.toml` presets and optional admin-selectable `baseImage`/`arch` overrides later.

##### Cons

- First-boot `mise install` adds cold-start latency unless base images pre-warm common runtimes.
- Custom OS packages or `arm64`-only toolchains wait for curated base-image preset support.

#### Option 1B: Per-org custom Dockerfiles / VM images and container registries

##### Pros

- Full OS, kernel, and architecture customization with fast warm starts once cached.

##### Cons

- Requires container build pipelines and registry credentials for every minor tool tweak.
- Breaks containerless local host execution and complicates self-hosting.

#### Option 1C: Unmanaged bare hosts (manual SSH setup)

##### Pros

- No bootstrap layer to maintain.

##### Cons

- Drifts across developers and fails reproducibility for autonomous webhook-triggered flows.

---

### Axis 2: Infra-agnostic architecture

```mermaid
flowchart LR
  subgraph Local["Local User Machine Sandbox (Default)"]
    LCLI["difflab CLI"] --> LHerdr["Herdr session: difflab (or local Docker / tmux)"]
    LHerdr -.->|"optional difflab sync"| Web
  end
  subgraph OSS["difflab (OSS Control Plane)"]
    CLI["CLI + MuxAdapter (herdr | tmux)"] --> Web["difflab-web SandboxService"]
    Web --> Prov["SandboxProvider Interface (ssh-pool | webhook | script)"]
  end
  subgraph Hosted["difflab-io (Hosted SaaS) + openbase (IaC)"]
    Prov -->|"HMAC webhook"| Runner["Cloud Run sandbox-runner"]
    Runner --> GCE["openbase gcp.VM (GCE Template + Idle Watchdog)"]
  end
```

#### Option 2A: Unified local + remote sandbox model (`local` Herdr session `difflab` / Docker + decoupled remote `SandboxProvider` + orthogonal `MuxBackend`)

##### Pros

- Every developer's own machine acts as a zero-cost sandbox by running Difflab flows inside an isolated Herdr session named `difflab` across **all three deployment modes**: offline local mode, self-hosted `difflab-web` (local launch with `difflab sync`, or remote dispatch over Tailscale/`ssh-pool`), and hosted SaaS (`difflab-io`, syncing artifacts into the same org UI alongside cloud VMs).
- Zero-fork self-hosting across any cloud or on-prem host (`ssh-pool`, `webhook`, `script`, or hosted `gce`).
- `herdr` and `tmux` work identically on local host, local Docker (`~` mounted), and remote VMs.
- Keeps cloud-specific GCE/Cloud Run provisioning cleanly isolated in `openbase` and `difflab-io` per [ADR 0001](../0001-self-contained-web-vs-composable-containers/ADR.md).

##### Cons

- Requires maintaining two thin `MuxAdapter`s (`herdr` and `tmux`) and the `webhook`/`script` JSON contract.

#### Option 2B: Cloud-coupled provisioning embedded inside `difflab-web`

##### Pros

- Fewer network hops when deploying exclusively on one cloud.

##### Cons

- Pulls cloud SDKs and IAM credentials into `difflab-web` and forces self-hosters to fork.

#### Option 2C: Bundle mux into compute providers or expose raw VM internals

##### Pros

- Fewer abstractions in v1.

##### Cons

- Blocks using `herdr` remotely or `tmux` locally and breaks callers when moving from persistent VMs to ephemeral sandboxes.

---

### Axis 3: Sandbox lifecycle management

```mermaid
stateDiagram-v2
  [*] --> provisioning : POST /acquire (first run for org + user)
  provisioning --> bootstrapping : VM + persistent disk created
  bootstrapping --> ready : bootstrap ok (sha256 synced)
  ready --> bootstrapping : POST /acquire (miseConfigSha256 mismatch)
  ready --> idle : no active SSH / mux activity
  idle --> ready : new SSH / POST /acquire
  idle --> stopped : 30m local idle watchdog (shutdown -h now, disk preserved)
  ready --> stopped : owner/admin POST /release (kill-switch, disk preserved)
  stopped --> ready : POST /acquire (warm wake, disk reused)
  stopped --> terminated : admin / retention cleanup (never self-terminated)
  terminated --> [*]
```

#### Option 3A: Persistent per-user sandbox + zero-TOFU SSH User CA + local idle watchdog & owner/admin-only release API

##### Pros

- Fast warm wakes with preserved Git checkouts and caches while keeping `acquire` and nullable `user_id` ready for future ephemeral task VMs.
- Short-lived (15–60m) least-privilege OpenSSH Ed25519 User CA certs (`utils/sshx`, pure `node:crypto`, no X11/agent forwarding) + pinned `hostPublicKey` eliminate static `authorized_keys` and TOFU prompts.
- Routine idle shutdown runs locally inside the VM/infra layer (30m idle `shutdown -h now`, observed via `SandboxProvider.status()`), so the sandbox never holds control-plane lifecycle credentials; explicit `POST /:id/release` is restricted strictly to org admins (`owner`/`admin`) and the sandbox owner for terminating ongoing or stuck tasks.

##### Cons

- Requires maintaining the local VM idle watchdog and `TrustedUserCAKeys` in `sshd_config` (with `authorized_keys` fallback for restricted `ssh-pool` hosts).

#### Option 3B: Open user-driven manual start/stop + static `authorized_keys`

##### Pros

- Minimal authorization and SSH setup.

##### Cons

- Any org member can disrupt another user's active flow, forgotten VMs leak compute cost, and static keys are hard to revoke.

#### Option 3C: Strictly ephemeral per-task VMs/containers destroyed immediately on exit

##### Pros

- Cleanest per-task isolation and zero idle compute cost.

##### Cons

- Higher cold-start latency and repeated repo cloning on every run; better adopted as a future provider mode behind the same opaque `acquire` API.

---

### Axis 4: Connecting LLM providers

```mermaid
flowchart LR
  subgraph A["Option 4A (Chosen): Env-Injected OpenRouter (v1) -> OpenRouter PKCE / Provisioning API (DIFF-360)"]
    AgentA["Agent in Sandbox (opencode / agy / claude)"] --> KeyA["v1: Deployment OPENROUTER_API_KEY (GCP SM / env) | Next: User OAuth PKCE or Capped Child Key"]
    KeyA -->|"OpenRouter API"| LLMA["OpenRouter (Anthropic / OpenAI / Google)"]
  end
  subgraph B["Option 4B (Future SaaS): Managed Proxy"]
    AgentB["Agent in Sandbox"] --> ProxyB["Difflab Metered LLM Proxy"]
    ProxyB -->|"Platform master key"| LLMB["Upstream LLM Providers"]
  end
```

#### Option 4A: Deployment-injected OpenRouter key in v1, transitioning to OpenRouter OAuth PKCE / Provisioning API (`DIFF-360`)

##### Pros

- Unblocks end-to-end LLM execution in sandboxes immediately without building or operating a custom PostgreSQL secret vault or LLM billing proxy in v1.
- Keeps the secret out of Git, Pulumi state, and PostgreSQL (injected via GCP Secret Manager / VM ADC in hosted `difflab-io`, or local env/CLI auth in local mode).
- Clean migration path (`DIFF-360`) to OpenRouter OAuth PKCE (1-click user BYO key) and Provisioning API capped child keys.

##### Cons

- In v1 alpha, hosted sandboxes share a deployment-level `OPENROUTER_API_KEY` until `DIFF-360` lands per-user PKCE / capped child keys.

#### Option 4B: Platform-managed SaaS LLM proxy and usage metering

##### Pros

- Turnkey onboarding with unified Difflab billing.

##### Cons

- Requires metering, quota enforcement, abuse protection, and billing infrastructure; deferred to a future SaaS tier.

#### Option 4C: Self-hosted local models inside GPU sandboxes

##### Pros

- Full data residency with no external LLM API calls.

##### Cons

- Prohibitive GPU VM cost and latency for general-purpose developer workstations.

---

### Axis 5: Credentials and secret management

```mermaid
flowchart TD
  Sandbox["Remote Sandbox Agent"] --> Forge["GitHub / GitLab / Linear / Jira / MCP"]
  Sandbox --> Cloud["Cloud Envs & LLM Keys"]
  Forge -->|"Short-lived OAuth / GitHub App tokens"| OAuth["OAuth & App Integrations (no static secrets)"]
  Cloud -->|"v1: GCP Secret Manager / env | Next: fnox external stores & OpenRouter PKCE (DIFF-360)"| Ext["External Secret Managers (no custom Postgres vault)"]
```

#### Option 5A: OAuth/Apps + external secret managers (`fnox` / GCP Secret Manager) — no custom Postgres vault

##### Pros

- Uses short-lived OAuth / GitHub App installation tokens wherever supported (GitHub, Linear/Jira, MCP servers).
- Avoids building, encrypting, rotating, and auditing a custom multi-tenant secret vault in PostgreSQL (and eliminates org-wide secret blast radius between org members).
- `workstation_configs.fnox_toml` stores secret references only—never plaintext values—and v1 hosted sandboxes fetch `OPENROUTER_API_KEY` and GitHub App credentials directly from GCP Secret Manager via VM ADC.
- Follow-up (`DIFF-360`) adds OpenRouter OAuth PKCE / Provisioning API capped keys and user/external `fnox` stores (1Password, Vault, AWS/GCP SM).

##### Cons

- Orgs needing custom cloud credentials beyond OAuth/Apps must wire an external `fnox` provider (or wait for `DIFF-360`).

#### Option 5B: Custom write-only encrypted Org Vault in PostgreSQL (`org_vault_secrets`)

##### Pros

- Self-contained UI for storing arbitrary org secrets without an external secret manager.

##### Cons

- Duplicates dedicated secret managers (GCP SM, AWS SM, 1Password, `fnox`), requires key rotation and audit logging, and risks org-level secret leakage across untrusted sandboxes.

#### Option 5C: Plaintext environment variables in `workstation_configs`

##### Pros

- Trivial to implement.

##### Cons

- Unacceptable security risk: secrets leak through config reads, UI views, logs, and database snapshots.

---

## Decision Outcome

Chosen options: **1A**, **2A**, **3A**, **4A**, and **5A** (with curated base-image presets, ephemeral task sandboxes, OpenRouter OAuth PKCE / Provisioning API + external `fnox` stores in `DIFF-360`, and a metered SaaS LLM proxy as non-breaking future extensions).

### 1. End-to-end system architecture

```mermaid
flowchart TD
  subgraph Laptop["Developer Laptop"]
    CLI["difflab CLI (dispatchFlowToSandbox + Local Herdr / SSH)"]
  end

  subgraph ControlPlane["difflab-web (Control Plane)"]
    API["/api/sandboxes/* + DTO Mappers + utils/sshx User CA"]
    DB["PostgreSQL (workstation_configs, sandboxes, sandbox_sessions)"]
    Obj["S3 / GCS (FLOW.md, PLAN.md, REVIEW.md, logs.txt)"]
    API --> DB
  end

  subgraph Infra["Compute Backend (Declarative SandboxProvider)"]
    Prov["gce | ssh-pool | webhook | script"]
  end

  subgraph Sandbox["Remote Sandbox Host / VM"]
    Boot["difflab sandbox bootstrap (utils/misex + org mise.toml + fnox)"]
    Mux["herdr or tmux (agent flow + OAuth/App and BYO LLM creds)"]
    Watch["Local Idle Watchdog (30m shutdown -h now)"]
    Sync["15s difflab sync heartbeat (sync-only token)"]
    Boot --> Mux
    Mux --> Sync
  end

  CLI -->|"1. POST /api/sandboxes/acquire (JWT + Ed25519 pubkey + mux)"| API
  API -->|"2. Provision or wake (HMAC webhook / pool / script)"| Prov
  Prov -->|"3. Start or reuse host"| Sandbox
  CLI -->|"4. Zero-TOFU SSH (15-60m cert + pinned hostPublicKey)"| Mux
  Sync -->|"5. Presigned PUT / sync"| Obj
```

### 2. Local vs. remote flow dispatch

```mermaid
flowchart TD
  Cmd["difflab flow go FLOW"] --> Flag{"--remote flag?"}

  Flag -->|"No (Local Machine Sandbox)"| LocalMode{"Local mode?"}
  LocalMode -->|"host (default)"| HostMux["Run in dedicated local Herdr session: difflab (or tmux)"]
  LocalMode -->|"docker"| LocalDoc["Start/reuse local Docker (~ mounted) + bootstrap"]
  LocalDoc --> DocMux["docker exec into container Herdr session: difflab (or tmux)"]
  HostMux --> LocalDisk["Writes .difflab/ on disk (optional difflab sync -> org UI)"]
  DocMux --> LocalDisk

  Flag -->|"Yes (Remote)"| Acquire["POST /api/sandboxes/acquire (JWT + pubkey + mux)"]
  Acquire --> Prov["SandboxProvider: gce | ssh-pool | webhook | script"]
  Prov --> Mismatch{"needsBootstrap (miseConfigSha256 mismatch)?"}
  Mismatch -->|"Yes"| BootCmd["Run difflab sandbox bootstrap on host"]
  Mismatch -->|"No"| RemoteMux["Zero-TOFU SSH -> launch in remote herdr or tmux"]
  BootCmd --> RemoteMux
  RemoteMux --> RemoteSync["15s difflab sync heartbeat (+ final sync on EXIT) -> S3/GCS + Postgres"]
```

### 3. Zero-TOFU SSH User CA, bootstrap convergence, and session lifecycle

```mermaid
sequenceDiagram
  participant CLI as difflab CLI
  participant API as difflab-web /api/sandboxes
  participant Prov as SandboxProvider
  participant VM as Remote Sandbox VM

  CLI->>API: POST /acquire (orgSlug, workspaceKey, clientPublicKey, muxBackend, flowRunId)
  API->>API: Verify membership, workspace, and findUserSandbox(orgId, userId)
  API->>API: Compare sandbox.miseConfigSha256 vs workstation.sha256 -> needsBootstrap
  API->>Prov: acquire(instanceName, mergedMiseToml, fnoxToml, needsBootstrap)
  Prov-->>API: host, port, sshUser, hostPublicKey, status
  API->>API: Sign 15-60m least-privilege SSH User CA cert (utils/sshx)
  API->>API: Upsert sandboxes (with new miseConfigSha256) + create active sandbox_session
  API-->>CLI: SandboxHandle (transport, mux, status, needsBootstrap)
  CLI->>VM: Zero-TOFU SSH (cert + pinned hostPublicKey)
  opt needsBootstrap == true
    CLI->>VM: difflab sandbox bootstrap --instance INSTANCE
  end
  CLI->>VM: Launch flow in herdr or tmux + 15s difflab sync heartbeat
  Note over VM: Routine stop via local 30m idle watchdog (no control-plane token on VM)
  Note over API: Force stop via org admin or sandbox owner calling POST /api/sandboxes/id/release
```

- **Attach, store reconstruction, and flow progress:** Detailed in [ADR 0005: Remote Flows](../0005-remote-flows/ADR.md) (CLI dispatch, inbound webhooks, scoped `difflab sync`, 15s heartbeat + `304` polling, `FLOW.md` execution metadata, and `difflab sandbox attach`).

### 4. Data model and storage split

```mermaid
erDiagram
  organizations ||--o{ workstation_configs : defines
  workspaces ||--o{ workstation_configs : overrides_future
  organizations ||--o{ sandboxes : owns_rls
  users ||--o{ sandboxes : assigned_v1
  sandboxes ||--o{ sandbox_sessions : runs
  workspaces ||--o{ sandbox_sessions : scopes
  users ||--o{ sandbox_sessions : launches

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
    text provider_kind "local, gce, ssh-pool, webhook, or script"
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
    timestamp ended_at "nullable"
  }
```

- **PostgreSQL (`libs/difflab-db`):** `workstation_configs`, `sandboxes`, and `sandbox_sessions` (all `organization_id` RLS), plus `users.preferred_mux_backend`.
- **Deployment env / secret store (outside DB):** `DIFFLAB_SANDBOX_PROVIDER`, cloud credentials, `ssh-pool` hosts, `webhook` secrets, `OPENROUTER_API_KEY` (via GCP Secret Manager / env in v1), and `DIFFLAB_SANDBOX_SSH_CA_PRIVATE_KEY`.
- **Local mode (`local.sqlite`):** Stores only local mux preference.

### 5. Control-plane API and authorization contract

All control-plane routes live under `/api/sandboxes/*`, enforce authentication and org membership, and map DB rows through explicit DTO mappers (`workstationConfigDTO`, `sandboxSessionDTO`).

| Endpoint | Allowed callers | Purpose and lifecycle ownership |
| --- | --- | --- |
| `POST /api/sandboxes/acquire` | Authenticated org member | Provision or wake the caller's sandbox (`findUserSandbox`), detect `miseConfigSha256` drift (`needsBootstrap`), sign a 15–60m least-privilege SSH User CA cert (`permit-pty`, `permit-user-rc`, `permit-port-forwarding`), and create an `active` `sandbox_sessions` row. |
| `GET /api/sandboxes/:id/status` | Sandbox owner or org admin (`owner`/`admin`) | Return live host status (`provisioning`, `bootstrapping`, `ready`, `stopped`, `terminated`) from `SandboxProvider.status()`. |
| `POST /api/sandboxes/:id/release` | Sandbox owner or org admin (`owner`/`admin`) only | Explicit kill-switch to stop a sandbox and terminate ongoing/stuck tasks. Never called by the sandbox VM itself; routine stops are handled locally by the VM idle watchdog (`shutdown -h now`) and observed via `status()`. |
| `GET /api/sandboxes/:id/sessions` | Sandbox owner or org admin (`owner`/`admin`) | List `active` and `ended` `sandbox_sessions` for CLI attach and Web UI status. |
| `POST /api/sandboxes/:id/sessions/:sessionId/end` | Session owner or org admin (`owner`/`admin`) | Explicitly mark a `sandbox_sessions` row `ended` when terminating an ongoing task from the CLI or Web UI (the sandbox VM never holds control-plane lifecycle credentials). |
| `GET /api/sandboxes/workstations/:orgSlug` | Authenticated org member | Fetch org `mise.toml`, `fnox.toml`, and `sha256` (no plaintext secrets). |
| `PUT /api/sandboxes/workstations/:orgSlug` | Org `owner` or `admin` only | Update org `mise.toml` / `fnox.toml` and recompute `sha256` (triggering `needsBootstrap` on next `acquire`). |

### 6. Interfaces and declarative config

```ts
type MuxBackend = 'herdr' | 'tmux'

interface SandboxAcquireInput {
  orgId: string
  orgSlug: string
  workspaceKey: string
  userId: string
  instanceName: string
  mergedMiseToml: string
  fnoxToml: string | null
  muxBackend: MuxBackend
  muxSession: string
  flowRunId?: string
  needsBootstrap?: boolean
}

interface SandboxHandle {
  sandboxId: string
  sessionId: string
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
  needsBootstrap: boolean
}

interface SandboxProvider {
  readonly kind: 'gce' | 'ssh-pool' | 'webhook' | 'script'
  acquire(input: SandboxAcquireInput): Promise<ProviderAcquireResult>
  status(externalId: string): Promise<'ready' | 'stopped' | 'missing'>
  release(externalId: string): Promise<void>
}
```

```toml
# Deployment-level provider config (or DIFFLAB_SANDBOX_* env vars)
[sandbox]
provider = "webhook" # gce | ssh-pool | webhook | script
default_mux = "herdr" # herdr | tmux

[sandbox.webhook]
url = "https://sandbox-runner.internal" # POST /acquire, GET /status/:id, POST /release
signing_secret_env = "DIFFLAB_SANDBOX_WEBHOOK_SECRET"

[sandbox.ssh_pool]
hosts = ["dev-box-1.tailnet.ts.net"]
user = "difflab"

[sandbox.script]
command = "/usr/local/bin/my-sandbox-hook" # JSON stdin -> JSON stdout
```

### Positive Consequences

- Zero-fork self-hosting across any cloud (`ssh-pool`, `webhook`, `script`, `gce`).
- Consistent `herdr` or `tmux` UX locally and remotely with automatic `mise_config_sha256` drift convergence.
- Clear security boundary separating OAuth/App integrations and external secret managers from the sandbox control plane, with shutdown restricted to watchdog/runner/owner/admin.
- `difflab flow --remote`, CLI attach, Web UI, and [ADR 0005](../0005-remote-flows/ADR.md) webhooks share one `SandboxHandle` contract.

### Negative Consequences

- Requires maintaining `difflab sandbox bootstrap`, two `MuxAdapter`s, a GCE base image, and an idle watchdog.
- Requires securing the SSH User CA private key and host network reachability.

### Repository ownership boundary

- **`difflab` (OSS):** `difflab sandbox bootstrap`, `dispatchFlowToSandbox`, PostgreSQL schema (`0010_sandboxes`), `utils/sshx`, `utils/misex`, `MuxAdapter` (`herdr` | `tmux`), `/api/sandboxes/*`, and declarative `SandboxProvider` (`ssh-pool`, `webhook`, `script`).
- **`openbase` (`libs/components/gcp/vm.go`, `DIFF-352`):** Generic GCP VM base image recipe and GCE VM provisioning Pulumi primitives (`mise.toml`, `fnox`, SSH CA pubkey, idle auto-shutdown).
- **`difflab-io` (hosted SaaS):** Instantiates the `openbase` GCE sandbox component in `infra/env`, runs the hosted Cloud Run `sandbox-runner`, and manages GCP Secret Manager secrets (`difflab-{dev,prod}-{github-app,linear-app,openrouter}`).

### Open Unknowns

- Private-VPC reachability (public IP, GCP IAP tunnel, Tailscale, or bastion `ProxyCommand`).
- Curated `baseImage`/`arch` preset catalog and starter `mise.toml` templates in the UI.
- Per-user OpenRouter OAuth PKCE / Provisioning API capped keys and external `fnox` secret store wiring (tracked in `DIFF-360`).
- Self-service per-org BYO compute providers (`webhook` with SSRF guards or `ssh-pool` using the deployment's SSH User CA pubkey; never `script` in multi-tenant SaaS).
- Deep security audit of RBAC enforcement, TOML injection, `ProxyCommand` handling, and runner replay protection (tracked in `DIFF-358`).

## References

- [ADR 0001: Self-contained `difflab-web` with injected execution adapters](../0001-self-contained-web-vs-composable-containers/ADR.md)
- [ADR 0002: Organization, Team, and Workspace taxonomy](../0002-org-team-workspace-taxonomy/ADR.md)
- [ADR 0003: Unified personal and org namespaces, UUID-scoped object storage, and per-user two-way sync](../0003-namespaces-object-storage-and-sync/ADR.md)
- [ADR 0005: Remote Flows: Dispatch, Inbound Webhooks, Store Sync, Live Progress, and Attach](../0005-remote-flows/ADR.md)
