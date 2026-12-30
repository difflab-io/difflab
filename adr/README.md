# Architecture Decision Records

Records use a [MADR](https://adr.github.io/madr/)-derived format that compares options before stating the decision; see [template.md](template.md). Each new record lives at `NNNN-kebab-title/ADR.md`, numbered sequentially. Put diagrams and other static resources in the same directory and link to them relative to `ADR.md` (for example, `./topology.svg`). Existing flat `NNNN-kebab-title.md` records remain at their original paths and count toward numbering. A proposed record describes a decision under discussion, not an implemented contract. Add a linked row below only after authoring a record; link to `NNNN-kebab-title/ADR.md` for new records or the original flat path for legacy records.

| ADR | Status | Summary |
| --- | --- | --- |
| [0001](0001-self-contained-web-vs-composable-containers/ADR.md) | proposed | Self-contained `difflab-web` with injected execution adapters vs. composable containers |
| [0002](0002-org-team-workspace-taxonomy/ADR.md) | proposed | Organization, Team, and Workspace taxonomy with zero-ceremony local mode and seamless local-to-cloud crossover |
| [0003](0003-namespaces-object-storage-and-sync/ADR.md) | proposed | Unified personal and org namespaces, UUID-scoped object storage with per-user org isolation, and brokered two-way sync |
| [0004](0004-sandboxes/ADR.md) | proposed | Sandboxes: declarative `mise.toml` environments, infra-agnostic `SandboxProvider` & `MuxBackend`, lifecycle/SSH User CA/shutdown API, OpenRouter LLM access, and OAuth + external `fnox` secrets |
| [0005](0005-remote-flows/ADR.md) | deprecated | Remote flows: CLI dispatch (`dispatchFlowToSandbox`), inbound webhooks (Linear, Jira, GitHub, GitLab) with Postgres delivery dedupe & async handoff, scoped `difflab sync`, 15s heartbeat + `304` polling, and native Herdr/`ssh -t` attach (superseded by ADR 0009 and ADR 0010) |
| [0006](0006-flow-and-engineering-metrics/ADR.md) | proposed | Flow and engineering metrics in PostgreSQL via `MetricsStore` (`flow_runs`, `metrics_rollups`), deterministic write-time buckets, `autoblame` defect tracing, `difflab sync` drain, and `org / workspace / repo / user` scope slicing back to org creation |
| [0007](0007-bot-and-human-attribution-model/ADR.md) | proposed | Bot vs. human attribution via `bot_principals`, `user_external_identities`, and an evidence-based `difflab-attribution` skill invoked by `difflab-flow` `go` to score human contribution from sessions, prior ticket flows, and artifacts |
| [0008](0008-sandbox-runner-daemon/ADR.md) | proposed | Environment-aware `difflab sandbox up`/`down` runner daemon (`local` and `remote`, persistent and `--once`), WebSocket-first `/api/sandboxes/runners/ws` transport with DB `leaseToken` fencing and optional HTTP fallback, `libs/difflab-sandbox` shared runtime and coding harness orchestrator, inbound GitHub and Linear webhook verification into `flow_dispatch_jobs`, local-first dispatch with concurrency limits and remote fallback, scoped `sandbox_runner` and `job_sync` JWTs, `difflab-flows` project-to-worktree `herdr` and `tmux` conventions, Sandboxes app workstations/active-runs views, decoupled default `autoreview`/`autoaddress` flows, and `difflab-setup` onboarding |
| [0009](0009-sandbox-connectrpc-service-and-persistence-split/ADR.md) | proposed | Dedicated TypeScript/Bun ConnectRPC sandbox service (`apps/difflab-sandbox-api`, zero SSH, isolated behind `proto/sandbox/v1`), Postgres-only `difflab-web` and SQLite-only `difflab-cli` split, and container-first OpenBase Kubernetes deployment |
| [0010](0010-inbound-webhooks-and-event-dispatch/ADR.md) | proposed | Kubernetes-forward inbound webhooks and event dispatch: Postgres transactional outbox without cloud queues, ConnectRPC `DispatchJob` handoff, bot-echo loop prevention, Envoy Gateway `PublicPaths` routing, and redacted delivery retention with manual replay |

## References

- [Architecture Decision Records](https://github.com/architecture-decision-record/architecture-decision-record)
- [MADR template](https://github.com/architecture-decision-record/architecture-decision-record/tree/main/locales/en/templates/decision-record-template-of-the-madr-project)
