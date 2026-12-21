# Environment-Aware Sandbox Runner Daemon, WebSocket Runner Transport, and Local-First Dispatch

- Status: proposed
- Deciders: Difflab maintainers
- Date: 2026-12-12

## Context and Problem Statement

Difflab splits sandbox lifecycle and flow runs across two network hops from [ADR 0001](../0001-self-contained-web-vs-composable-containers/ADR.md), [ADR 0004](../0004-sandboxes/ADR.md), and [ADR 0005](../0005-remote-flows/ADR.md).

```mermaid
flowchart LR
  subgraph Control["Control Plane (apps/difflab-web)"]
    Web["Vercel (difflab-io), Docker (OSS), or Local SQLite"]
    Store["Neon / Postgres + GCS / S3"]
    Web <--> Store
  end

  subgraph Compute["SandboxProvider"]
    Prov["difflab-io: HMAC webhook to Cloud Run to GCE\nOSS: webhook, ssh-pool, or script"]
  end

  subgraph VM["Remote Cloud Sandbox"]
    SSHD["sshd (SSH User CA) + idle watchdog"]
    Mux["herdr / tmux + difflab sync"]
    SSHD --> Mux
  end

  CLI["apps/difflab-cli"] -->|"1. Acquire sandbox"| Web
  Web -->|"2. Wake VM"| Prov
  Prov -->|"3. Start or create VM"| VM
  Web -->|"4. Short-lived SSH cert"| CLI
  CLI -->|"5. Direct inbound SSH"| SSHD
  Mux -->|"6. Outbound HTTPS sync"| Store
```

This design leaves three gaps:

1. Developer laptops sit behind NAT (network address translation) and cannot receive remote flow jobs without inbound SSH.
2. Web UI triggers and webhooks (automated HTTP event notifications) have no laptop to open inbound SSH into a cloud VM.
3. Adding a laptop daemon (background worker process) while keeping remote SSH push splits execution into two separate engines.

If we do nothing, teams pay for cloud VMs while their laptops sit idle, and headless remote runs stay blocked on inbound SSH.

## Decision Drivers

The new design must meet these constraints:

- Open zero inbound ports on laptops and private cloud VMs.
- Run one protocol across local SQLite, self-hosted Docker, Cloud Run, GKE, AWS, and Vercel Fluid Compute without a required OSS broker per [ADR 0001](../0001-self-contained-web-vs-composable-containers/ADR.md).
- Push jobs in under 50 ms with zero idle database polling.
- Route jobs to an online laptop first up to its concurrency limit, then fall back to a remote sandbox.
- Keep user and lifecycle tokens off remote VMs per [ADR 0004](../0004-sandboxes/ADR.md).
- Handle network lag, laptop sleep, and split-brain wake-ups cleanly without a background cron job.
- Support parallel `herdr` and `tmux` workflows inside one `difflab-flows` session without stealing terminal focus.

## Considered Options

### Axis 1: Runner Transport

```mermaid
flowchart TD
  Eval["Runner transport"] --> WS["Option 1A (Chosen): WebSocket + DB leases"]
  Eval --> LP["Option 1B: HTTP polling only"]
  Eval --> SSE["Option 1C: SSE stream"]

  WS --> WSNote["Under 50 ms push, zero idle DB load\nWorks on Node, Docker, Cloud Run, GKE, AWS, and Vercel Fluid Compute\nFalls back to HTTP claim if a proxy blocks Upgrade"]
  LP --> LPNote["1s to 10s idle lag and continuous DB polling"]
  SSE --> SSENote["One-way stream still needs separate HTTP POST calls"]
```

| Transport | 1 to 10 devs | 100 devs | 1,000 devs | Idle DB load | Latency |
| --- | --- | --- | --- | --- | --- |
| Node / Docker WebSocket | $0 extra | $0 extra | $0 extra | Zero | Under 50 ms |
| Cloud Run WebSocket (0.5 vCPU) | $5 to $12/mo | $10 to $20/mo | $25 to $50/mo | Zero | Under 50 ms |
| Vercel Fluid Compute WebSocket | $0 (in Pro) | $5 to $15/mo | $20 to $40/mo | Zero | Under 50 ms |
| Vercel HTTP short-poll (10s) | $0 | $3 to $5/mo | $40+/mo | 10 to 100 QPS | 1 to 10 s |

Prior art splits control-plane transports by interactive needs:

- GitHub Actions and ARC use outbound HTTPS long-polling for stateless batch CI jobs.
- Coder uses WebSockets with HTTP fallback for live workspace events and tunnels behind NAT.
- E2B and Daytona use bidirectional gRPC and WebSockets for low-latency agent streaming.

#### Option 1A: WebSocket-First with Durable DB Leases (Chosen)

A lease is a timed lock in the database that expires if a worker stops responding.

```mermaid
sequenceDiagram
  participant Runner as libs/difflab-sandbox (daemon)
  participant Hub as apps/difflab-web (SandboxRunnerWsHub)
  participant DB as libs/difflab-db (SQLite / Postgres)
  participant Caller as Webhook / UI / CLI

  Runner->>Hub: Outbound WSS Upgrade (Bearer JWT)
  Runner->>Hub: Register runner + capacity
  Hub->>DB: Mark online (presence lease) + drain queued jobs
  Caller->>Hub: Dispatch flow
  Hub->>DB: Enqueue + atomic claim (leaseToken)
  Hub-->>Runner: Push job.assign in under 50 ms
  loop Periodic heartbeat while running
    Runner->>Hub: job.heartbeat (leaseToken)
    Hub->>DB: Renew job lease
    Hub-->>Runner: Renew lease + fresh syncToken
  end
  Runner->>Hub: job.complete (leaseToken)
  Hub->>DB: Mark completed and free slot
```

##### Pros

- Works natively on Node, Bun, Docker, Cloud Run, GKE, AWS, and Vercel Fluid Compute with zero idle database polling.
- Stays cheap at scale with zero idle polling on Node, Docker, Cloud Run, and Vercel Fluid Compute.
- Preserves in-flight jobs across socket reconnects via durable DB leases, and falls back to HTTP claim if a proxy blocks upgrades.
- Leaves a single `DispatchQueueProvider` seam for multi-instance wake buses ([DIFF-374](https://linear.app/cloudvoyant/issue/DIFF-374/migrate-hosted-difflab-io-flow-dispatch-to-a-managed-serverless)).

##### Cons

- Adds a thin HTTP upgrade wrapper in `apps/difflab-web` and a reconnect loop in `libs/difflab-sandbox`.
- Multi-instance serverless deployments need a cross-instance wake bus (such as Upstash Redis or Cloud Run notify) for instant cross-replica push.

#### Option 1B: HTTP Polling Only

```mermaid
sequenceDiagram
  participant Runner as difflab sandbox up
  participant Web as apps/difflab-web
  participant DB as libs/difflab-db

  loop Repeated while idle
    Runner->>Web: POST claim
    Web->>DB: Refresh presence + poll queue
    Web-->>Runner: Empty
  end
  Runner->>Web: Separate POST calls for start, heartbeat, complete
```

##### Pros

- Uses plain HTTP requests without a WebSocket upgrade wrapper.

##### Cons

- Creates steady idle database load (10 to 100 QPS at scale) and 1 to 10 second dispatch lag on serverless deployments.

#### Option 1C: Server-Sent Events (SSE)

```mermaid
sequenceDiagram
  participant Runner as difflab sandbox up
  participant Web as apps/difflab-web
  participant Bus as Pub/Sub Bus

  Runner->>Web: One-way SSE stream
  Bus-->>Web: Wake event
  Web-->>Runner: Job available
  Runner->>Web: Separate HTTP POST calls for claim, heartbeat, complete
```

##### Pros

- Uses standard HTTP streaming for server-to-runner wake signals.

##### Cons

- Remains one-way, so the daemon still makes separate HTTP POST calls for every state change and still needs cross-instance pub/sub.

---

### Axis 2: Local vs Remote Execution Model

```mermaid
flowchart TD
  subgraph Opt2A["Option 2A (Chosen): One Environment-Aware Daemon"]
    Q1["apps/difflab-web (Queue + WS Hub)"]
    Q1 <-->|"WSS (User OIDC JWT)"| L1["Laptop (local mode)"]
    Q1 <-->|"WSS (Scoped runner JWT)"| R1["Remote VM (remote mode)"]
    L1 --> Eng["Shared libs/difflab-sandbox engine"]
    R1 --> Eng
  end

  subgraph Opt2B["Option 2B (Rejected): Split Local Daemon + Remote SSH Push"]
    Q2["apps/difflab-web"]
    Q2 <-->|"Outbound daemon"| L2["Laptop engine"]
    Q2 -.->|"Blocked by NAT"| R2["Remote sshd push engine"]
  end
```

#### Option 2A: One Environment-Aware Daemon (Chosen)

##### Pros

- Runs the same daemon (`libs/difflab-sandbox`) on developer laptops, Docker containers, and cloud VMs.
- Auto-detects `remote` inside provisioned sandboxes and defaults to `local` on developer workstations.
- Removes inbound SSH from autonomous dispatch while keeping SSH User CA for interactive attach.

##### Cons

- Adds small environment-specific behavior for remote token auth, drift bootstrap, and VM idle state reporting.

#### Option 2B: Local Daemon Plus Remote SSH Push

##### Pros

- Needs no daemon or runner token on remote VMs.

##### Cons

- Duplicates queue, concurrency, and sync logic across two engines and blocks private-VPC VMs without a bastion.

---

### Axis 3: Staleness, Interruption Policy, and Credential Scoping

```mermaid
flowchart LR
  subgraph Opt3A["Option 3A (Chosen): Split Least-Privilege JWTs"]
    RT["sandbox_runner JWT"] -->|"Allowed"| RPath["Runner routes only"]
    RT -.->|"403"| Deny1["Lifecycle, orgs, and sync routes"]
    JT["Per-job job_sync JWT"] -->|"Allowed for target user + workspace"| SPath["Workspace sync route only"]
    JT -.->|"403"| Deny2["Other users, other workspaces, lifecycle"]
  end

  subgraph Opt3B["Option 3B (Rejected): Standing Org Token"]
    OrgTok["Org API Key on VM"] --> AllRoutes["All members, workspaces, and lifecycle routes"]
  end
```

#### Option 3A: Dual Leases, Configurable Interruption Policy, and Split JWTs (Chosen)

##### Pros

- Separates runner presence (60s default) from job ownership (5m local, 2m remote) so normal network lag never kills healthy runs.
- Expires stale leases lazily inside normal SQL transactions with zero cron jobs.
- Lets organizations configure local interruption policy (`mark-interrupted` default vs `failover-remote`, with workspace and repo overrides in [DIFF-375](https://linear.app/cloudvoyant/issue/DIFF-375/hierarchical-organization-settings-overridable-at-workspace-and)) and fences waking laptops with `job.fenced`.
- Keeps standing user and lifecycle credentials off shared cloud VMs.

##### Cons

- Uncommitted Git edits on a dead laptop do not transfer to a remote failover VM.
- Adds two scoped JWT handlers in `apps/difflab-web`.

#### Option 3B: Single Short Lease, Cron Sweeper, and Standing Org Token

##### Pros

- Uses one lease field and one token type.

##### Cons

- Violates [ADR 0004](../0004-sandboxes/ADR.md) by exposing org-wide credentials on VMs and forces a separate cron worker.

## Decision Outcome

Chosen options: 1A, 2A, and 3A. They deliver under-50 ms push dispatch with zero idle polling and enforce least-privilege tokens. They also unify execution inside `libs/difflab-sandbox` and split cloud backends into packages like `libs/difflab-gce-sandbox-provider`.

### 1. Target Architecture and Module Boundaries

#### 1a. Routing and Compute Wake

```mermaid
flowchart TD
  Triggers["GitHub / Linear webhooks, Web UI, or CLI"] --> Svc["apps/difflab-web: WebhookService + SandboxRunnerService"]
  Svc --> Queue["DispatchQueueProvider -> libs/difflab-db (SQLite / Postgres RLS)"]
  Queue --> LocalFree{"Online local runner\nunder concurrency limit?"}

  LocalFree -->|"yes"| RouteLocal["Assign local -> WS push job.assign"]
  LocalFree -->|"no"| RemoteFree{"Online remote runner\nunder concurrency limit?"}

  RemoteFree -->|"yes"| RouteRemote["Assign remote -> WS push job.assign + syncToken"]
  RemoteFree -->|"no"| Wake["SandboxProvider.acquire()\n(libs/difflab-gce-sandbox-provider or other backend)"]
  Wake --> BootRemote["Remote sandbox boots with runner token\nConnects to WS and drains queued job"]
```

#### 1b. Control Plane, Shared Sandbox Library, and Unified Runners

```mermaid
flowchart TD
  subgraph WebPlane["apps/difflab-web"]
    Entry["WS Upgrade + SvelteKit server"]
    Auth["Scoped runner + job_sync JWT auth"]
    Hub["SandboxRunnerWsHub + HTTP fallback"]
    Svc["SandboxRunnerService + DbDispatchQueueProvider"]
    UI["/<owner>/sandboxes UI"]
    Entry --> Auth --> Hub --> Svc
  end

  subgraph Local["Developer Laptop (local mode)"]
    LD["libs/difflab-sandbox: SandboxRunnerDaemon\n(User OIDC JWT + libs/difflab-config)"]
    LMux["difflab-flows in ~/.difflab/checkouts + HarnessOrchestrator"]
    LD --> LMux
  end

  subgraph Remote["Remote Sandbox (remote mode)"]
    RD["libs/difflab-sandbox: SandboxRunnerDaemon\n(sandbox_runner + per-job job_sync JWTs)"]
    RMux["Drift bootstrap + difflab-flows + idle state"]
    RD --> RMux
  end

  Hub <-->|"Outbound WSS (presence + job leases)"| LD
  Hub <-->|"Outbound WSS (job.assign + syncToken)"| RD
  LMux -->|"Periodic difflab sync"| Store["GCS / S3 + Postgres"]
  RMux -->|"Periodic difflab sync (job_sync JWT)"| Store
  CLI["apps/difflab-cli (attach)"] -.->|"Interactive SSH User CA or provider attach"| RMux
```

Module ownership splits cleanly across packages:

- `libs/difflab-config`: owns user configuration (`$DIFFLAB_HOME/config.yaml`) for concurrency, multiplexer, repository directory, cleanup policy, and coding harnesses.
- `libs/difflab-db`: owns shared SQLite and Postgres tables for runners, dispatch jobs, and webhooks, plus cloud PostgreSQL RLS policies.
- `libs/difflab-sandbox`: owns the shared runtime (`SandboxRunnerDaemon`, `SandboxService`, `herdr`/`tmux` mux adapters, coding harness adapters, workstation helpers, and the `SandboxProvider` contract + HMAC webhook server).
- `libs/difflab-gce-sandbox-provider`: owns GCE Compute Engine provisioning behind `SandboxProvider` and serves as the template for future split cloud provider packages.
- `apps/difflab-web`: owns control-plane dispatch, WebSocket hub, scoped runner auth, webhook ingestion, and the `/<owner>/sandboxes` UI without importing any cloud SDKs.
- `apps/difflab-cli`: stays a thin CLI wrapper delegating sandbox commands to `libs/difflab-sandbox`, plus `difflab setup --install` and bundled `autoreview` and `autoaddress` flows.

#### 1c. Inside `libs/difflab-sandbox`

A multiplexer is a tool that manages terminal sessions and windows (`herdr` or `tmux`). A worktree is a linked Git checkout on its own branch.

```mermaid
flowchart TD
  Assign["job.assign received"] --> Repo["Resolve parent repo\n(config override or ~/.difflab/checkouts/repo)"]
  Repo --> MuxPick{"Mux backend?"}

  MuxPick -->|"herdr (default)"| HerdrWT["Parent project in difflab-flows\nNested Git worktree workspace (no focus)"]
  MuxPick -->|"tmux"| TmuxWT["Git worktree + detached repo/label window\nin difflab-flows"]

  HerdrWT --> Orch["HarnessOrchestrator\n(agy, claude, codex, opencode, pi, cursor)"]
  TmuxWT --> Orch
  Orch --> Streams["Stream live progress + capture conversationId"]
  Streams --> Finish["Turn ends -> final difflab sync + report job done"]
  Finish --> PostRun{"Persistent mode AND\nresume-interactive?"}
  PostRun -->|"yes"| Resume["Hand off tab to interactive agent conversation"]
  PostRun -->|"no (or ephemeral --once)"| ExitClean["Exit cleanly"]
```

### 2. Local vs Remote and Persistent vs Ephemeral Modes

Environment (`local` vs `remote`) and lifetime (persistent vs ephemeral) are independent choices inside the same daemon:

- Local mode runs on a laptop with user OIDC auth. It runs primary jobs when online and never mutates host tools or shuts down the machine.
- Remote mode runs in a cloud sandbox with a runner token and per-job sync tokens. It handles fallback jobs, applies tool drift on boot, and reports idle state.
- Persistent mode (`difflab sandbox up`) runs an asynchronous concurrency pool in `difflab-flows` tabs and keeps recent finished tabs open for inspection.
- Ephemeral mode (`difflab sandbox up --once`) runs one job synchronously with live container logs and blocks on final sync before exiting. It exits 0 after handled failures or empty-queue timeouts.

### 3. Lease Lifecycle, Interruption Policy, and Split-Brain Fencing

Difflab separates worker presence from job ownership with two independent database leases. Organizations configure lease timeouts and `localInterruptionPolicy` today, and [DIFF-375](https://linear.app/cloudvoyant/issue/DIFF-375/hierarchical-organization-settings-overridable-at-workspace-and) adds workspace and repository overrides.

```mermaid
flowchart TD
  subgraph Presence["Presence Lease (default 60s)"]
    PReg["Runner connects"] --> POn["online (renews every 15s via WS ping)"]
    POn -->|"Clean WS close"| POff["offline immediately"]
    POn -->|"Silent drop (60s)"| PExp["Expired -> new auto jobs route to remote"]
  end

  subgraph JobLease["Job Lease (default 5m local / 2m remote + leaseToken)"]
    JClaim["Atomic DB claim mints T1"] --> JRun["running (renews every 15s via heartbeat)\nAbsorbs Wi-Fi lag, brief sleep, and WS reconnect"]
    JRun -->|"Finishes with T1"| JDone["completed (slot freed)"]
    JRun -->|"Lease expires"| JType{"Assigned target?"}
    JType -->|"remote (Spot/pod loss)"| JRemoteRequeue["Auto-requeue remote (new token T2)"]
    JType -->|"local (laptop offline)"| JPolicy{"localInterruptionPolicy?"}
    JPolicy -->|"mark-interrupted (default)"| JInt["Mark interrupted (manual retry or Run on remote in UI)\nAvoids duplicate LLM spend and lost local edits"]
    JPolicy -->|"failover-remote (opt-in)"| JFailover["Flip auto job to remote (new token T2)"]
    JInt -.->|"Old laptop wakes with stale T1"| JFence["Server sends job.fenced\nLaptop kills local job and skips sync"]
    JFailover -.->|"Old laptop wakes with stale T1"| JFence
  end
```

```mermaid
sequenceDiagram
  participant Laptop as Laptop (local)
  participant Web as apps/difflab-web
  participant Remote as Remote VM (remote)

  Laptop->>Web: WSS register
  Web-->>Laptop: job.assign J1 (T1, 5m local lease)
  Note over Laptop: Battery dies or lid stays closed
  Note over Web: 60s: presence expires -> new auto jobs go remote
  Note over Web: 5m: J1 lease expires -> mark-interrupted (default) OR failover-remote (opt-in)
  Web-->>Remote: If failover-remote: job.assign J1 (T2, syncToken)
  Note over Laptop: Laptop wakes up later
  Laptop->>Web: job.heartbeat J1 (stale T1)
  Web-->>Laptop: job.fenced J1
  Laptop->>Laptop: Kill local process group and skip final sync
```

### 4. Developer Experience: Finding, Attaching, and Cleaning Up Flows

```mermaid
flowchart TD
  Dev["Developer"] -->|"Web view"| WebUI["/<owner>/sandboxes UI\nTab 1 Active: online sandboxes, dev machines, running flows\nTab 2 Config: org sandbox configuration and webhooks"]
  Dev -->|"CLI view"| CLI["difflab sandbox status / attach / logs"]
  Dev -->|"Direct mux attach"| Session["difflab-flows session"]
  CLI --> Session

  Session --> Herdr["herdr: ~/.difflab/checkouts/repo -> nested Git worktree"]
  Session --> Tmux["tmux: detached repo/label window -> Git worktree"]

  Herdr --> Exit["Flow exits -> label ok: or fail:"]
  Tmux --> Exit

  Exit -->|"Success"| Retain["Keep 5 newest ok: tabs\nClose older ok: tabs automatically"]
  Exit -->|"Failure"| KeepFail["Keep fail: tabs open\nNever close automatically"]
  Retain --> Clean["difflab sandbox clean\nCloses finished tabs and prunes old logs\n--worktrees deletes worktrees only (never user ~/Projects)"]
  KeepFail --> Clean
```

- Developers inspect active and finished runs from `/<owner>/sandboxes` (two topbar tabs like Metrics: `Active` and `Sandbox Config`), the CLI, or directly inside `difflab-flows`.
- The `Active` tab groups running flows directly under each online sandbox and developer machine so teams see what flow runs where. Workspace and repository filtering follow in [DIFF-375](https://linear.app/cloudvoyant/issue/DIFF-375/hierarchical-organization-settings-overridable-at-workspace-and).
- Cleanup closes finished tabs and prunes old logs, and it never touches human repositories under `~/Projects` (Difflab keeps its own isolated clones under `~/.difflab/checkouts`).

### 5. Inbound GitHub and Linear Webhooks

```mermaid
flowchart TD
  Ext["GitHub or Linear POST"] --> Secret["Load app secret or decrypt per-integration secret"]
  Secret --> Verify{"Valid raw-byte HMAC\n(+ Linear 60s timestamp)?"}
  Verify -->|"no"| Reject401["Return 401 (zero DB writes)"]
  Verify -->|"yes"| Dedupe{"New delivery key?"}
  Dedupe -->|"no"| Dup200["Return 200 (duplicate)"]
  Dedupe -->|"yes"| Ping{"Ping event?"}
  Ping -->|"yes"| Ping200["Mark verified -> Return 200"]
  Ping -->|"no"| Match{"Matches trigger rule?"}
  Match -->|"no"| Ignored202["Mark ignored -> Return 202"]
  Match -->|"yes"| Enqueue["Dispatch job + WS push -> Return 202 (under 1s)"]
```

Authenticated webhook routes and the Sandboxes UI show verification status and recent deliveries. Teams use them to make sure that GitHub and Linear events arrive and launch flows.

### 6. Split Provider Packages and Deployment Topologies

`apps/difflab-web` never imports cloud SDKs. `libs/difflab-sandbox/src/provider/` owns the `SandboxProvider` contract, the generic adapters (`webhook`, `script`, `ssh-pool`), and the reusable HMAC webhook server. Cloud backends live in standalone packages (`libs/difflab-<cloud>-sandbox-provider`), with `libs/difflab-gce-sandbox-provider` built first.

```mermaid
flowchart TD
  subgraph WebPkg["apps/difflab-web (Zero Cloud SDKs)"]
    Web["SandboxRunnerService + SandboxRunnerWsHub"]
    ProvSel{"DIFFLAB_SANDBOX_PROVIDER"}
    Web --> ProvSel
    ProvSel -->|"unset"| Static["Outbound WS from laptops or static workers"]
    ProvSel -->|"webhook"| WH["WebhookSandboxProvider (HMAC HTTP)"]
    ProvSel -->|"script"| SC["ScriptSandboxProvider (JSON stdin/stdout)"]
    ProvSel -->|"ssh-pool"| SP["SshPoolSandboxProvider (static SSH pool)"]
  end

  subgraph Providers["Split Cloud Provider Packages"]
    GCE["libs/difflab-gce-sandbox-provider (Current)\nReused by difflab-io Cloud Run and self-hosted GCP"]
    VS["Future: libs/difflab-vercel-sandbox-provider"]
    GKE["Future: libs/difflab-k8s-sandbox-provider"]
    AWS["Future: libs/difflab-aws-sandbox-provider"]
    Self["Self-hosted script (Docker, Proxmox, Fly, bare metal)"]
  end

  WH -->|"runnerToken + apiUrl + wsUrl"| GCE
  WH -->|"runnerToken + apiUrl + wsUrl"| VS
  WH -->|"runnerToken + apiUrl + wsUrl"| GKE
  WH -->|"runnerToken + apiUrl + wsUrl"| AWS
  SC -->|"JSON stdin"| Self

  GCE -.->|"Outbound WSS"| Web
  VS -.->|"Outbound WSS"| Web
  GKE -.->|"Outbound WSS"| Web
  AWS -.->|"Outbound WSS"| Web
  Self -.->|"Outbound WSS"| Web
```

```mermaid
flowchart TD
  subgraph Single["Single-Instance (Local, Docker, or 1 Cloud Run / ECS Instance)"]
    SWeb["apps/difflab-web (WS Hub)"] <--> SEv["In-process EventEmitter wake"]
  end

  subgraph Multi["Multi-Instance (Vercel Fluid Compute or Multi-Replica Cloud Run / GKE)"]
    M1["Instance A (receives dispatch)"] -->|"1. INSERT + wake"| Bus["Wake Bus (DIFF-374)"]
    Bus -->|"2. Deliver wake"| M2["Instance B (holds runner WS)"]
    M2 -->|"3. Push job.assign"| MRunner["Connected Runner"]
  end
```

#### Monthly Cost Estimate and Hosting Plan

Assumptions: 8 work hours per day and 22 workdays per month. Laptops run 75 percent of flows at $0 cloud cost. Remote sandboxes run 25 percent (~10 remote flows per dev per month, 15 minutes each, 80 to 90 percent LLM wait). LLM tokens are not included.

| Topology | Remote Compute | 5 devs (1 org) | 50 devs (5 orgs) | 500 devs (25 orgs) |
| --- | --- | --- | --- | --- |
| Local-only | Laptop only | $0 | N/A | N/A |
| Self-hosted Docker (1 VPS) | Optional container or script | $5 to $20 | $15 to $40 | $40 to $120 |
| Vercel Fluid Compute + Vercel Sandbox | `@vercel/sandbox` Firecracker | $20 to $25 | $40 to $65 | $250 to $450 |
| Vercel + Cloud Run + GCE (current `difflab-io`) | `difflab-gce-sandbox-provider` (4 to 8 flows/VM, 15m idle stop) | $28 to $40 | $55 to $95 | $180 to $320 |
| GCP Cloud Run + GCE | `difflab-gce-sandbox-provider` (Spot/warm) | $15 to $30 | $45 to $85 | $150 to $290 |
| GKE Autopilot + `Job` pods | Ephemeral Spot pods (`--once`) | $20 to $40 | $55 to $130 | $160 to $280 |
| AWS ECS/EC2 + private EC2 | Private-subnet EC2 | $65 to $110 | $100 to $190 | $300 to $550 |

Hosting plan by stage:

1. Hosted `difflab-io` will continue using GCE through `libs/difflab-gce-sandbox-provider` (`e2-standard-4`, 4 to 8 concurrent flows per VM, 15-minute idle stop, about `$0.004` to `$0.008` per flow).
2. Self-hosted teams start with Docker Compose plus laptops running `difflab sandbox up` ($5 to $20/mo) and plug in any provider package or script without changing `apps/difflab-web`.
3. Any future cloud backend (Vercel Sandbox for sparse orgs under ~100 remote flows/mo, Kubernetes `Job` pods, or AWS) splits into its own package on top of `libs/difflab-sandbox/src/provider/`.

### Positive Consequences

- Delivers under-50 ms push dispatch and zero idle polling across all hosting modes.
- Runs remote flows at $0 cloud cost whenever the laptop of the developer is online.
- Removes inbound SSH from autonomous remote runs and enables private-VPC VMs.
- Keeps `apps/difflab-web` free of cloud SDKs while letting hosted `difflab-io` and self-hosted GCP teams share `libs/difflab-gce-sandbox-provider`.

### Negative Consequences

- Adds a thin WebSocket upgrade wrapper in `apps/difflab-web`, new shared and cloud RLS migrations in `libs/difflab-db`, and two scoped JWT handlers.
- Multi-instance serverless deployments need a cross-instance wake bus ([DIFF-374](https://linear.app/cloudvoyant/issue/DIFF-374/migrate-hosted-difflab-io-flow-dispatch-to-a-managed-serverless)) plus proactive daemon reconnects.
- Uncommitted Git edits on a dead laptop do not transfer to a failover sandbox.

### Open Unknowns

- Whether `difflab-io` will terminate `/ws` on Vercel Fluid Compute, on Cloud Run `sandbox-runner`, or by moving `difflab-web` to Cloud Run.
- When `difflab flow go --remote` will switch from direct CLI SSH launch to `POST /api/sandboxes/dispatch`.

## Decision History

- `2026-12-12`: Added `difflab sandbox up/down`, persistent vs ephemeral `--once` modes, `DispatchQueueProvider` ([DIFF-374](https://linear.app/cloudvoyant/issue/DIFF-374/migrate-hosted-difflab-io-flow-dispatch-to-a-managed-serverless)), GitHub and Linear webhooks, decoupled `autoreview` and `autoaddress` flows, and `difflab setup --install`.
- `2026-12-12`: Extracted `libs/difflab-sandbox` (workstation, `herdr`/`tmux` `difflab-flows` worktrees under `~/Projects`, coding harness adapters, daemon, and cleanup policy) and expanded `/<owner>/sandboxes`.
- `2026-12-13`: Adopted WebSocket-first transport with durable DB leases and split cloud providers starting with `libs/difflab-gce-sandbox-provider`. Extended default leases and added configurable `localInterruptionPolicy` with [DIFF-375](https://linear.app/cloudvoyant/issue/DIFF-375/hierarchical-organization-settings-overridable-at-workspace-and).

## References

- [ADR 0001: Self-contained `difflab-web` with injected execution adapters](../0001-self-contained-web-vs-composable-containers/ADR.md)
- [ADR 0003: Unified personal and org namespaces, UUID-scoped object storage, and per-user two-way sync](../0003-namespaces-object-storage-and-sync/ADR.md)
- [ADR 0004: Sandboxes: Workstations, Infra-Agnostic Execution, Lifecycle, LLM Providers, and Secrets](../0004-sandboxes/ADR.md)
- [ADR 0005: Remote Flows: Dispatch, Inbound Webhooks, Store Sync, Live Progress, and Attach](../0005-remote-flows/ADR.md)
- [Linear DIFF-359](https://linear.app/cloudvoyant/issue/DIFF-359/allow-local-workstations-to-claim-queued-flows-via-outbound-runner)
- [Linear DIFF-374](https://linear.app/cloudvoyant/issue/DIFF-374/migrate-hosted-difflab-io-flow-dispatch-to-a-managed-serverless)
- [Linear DIFF-375](https://linear.app/cloudvoyant/issue/DIFF-375/hierarchical-organization-settings-overridable-at-workspace-and)
- `difflab-io` hosted ADRs (`~/Projects/difflab-io`, `origin/main:adr/0001-hosted-gce-sandboxes-and-secrets/ADR.md`, `origin/main:adr/0002-hosted-webhook-dispatch/ADR.md`)
