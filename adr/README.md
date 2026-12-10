# Architecture Decision Records

Records use a [MADR](https://adr.github.io/madr/)-derived format that compares options before stating the decision; see [template.md](template.md). Each new record lives at `NNNN-kebab-title/ADR.md`, numbered sequentially. Put diagrams and other static resources in the same directory and link to them relative to `ADR.md` (for example, `./topology.svg`). Existing flat `NNNN-kebab-title.md` records remain at their original paths and count toward numbering. A proposed record describes a decision under discussion, not an implemented contract. Add a linked row below only after authoring a record; link to `NNNN-kebab-title/ADR.md` for new records or the original flat path for legacy records.

| ADR | Status | Summary |
| --- | --- | --- |
| [0001](0001-self-contained-web-vs-composable-containers/ADR.md) | proposed | Self-contained `difflab-web` with injected execution adapters vs. composable containers |
| [0002](0002-org-team-workspace-taxonomy/ADR.md) | proposed | Organization, Team, and Workspace taxonomy with zero-ceremony local mode and seamless local-to-cloud crossover |
| [0003](0003-namespaces-object-storage-and-sync/ADR.md) | proposed | Unified personal and org namespaces, UUID-scoped object storage with per-user org isolation, and brokered two-way sync |
| [0004](0004-sandboxes/ADR.md) | proposed | Sandboxes: declarative `mise.toml` environments, infra-agnostic `SandboxProvider` & `MuxBackend`, lifecycle/SSH User CA/shutdown API, BYO LLM providers, and OAuth + Org/Team Vault secrets |
| [0005](0005-inbound-webhooks-linear-and-github/ADR.md) | proposed | Verified `/api/webhooks/*` ingestion for Linear, Jira, GitHub, and GitLab in `difflab-web` via provider `WebhookAdapter`s, dual app/per-integration routes, idempotent PostgreSQL delivery logs, and async sandbox dispatch |
| [0006](0006-remote-flows/ADR.md) | proposed | Remote flows: CLI dispatch (`dispatchFlowToSandbox`), user/org-scoped `difflab sync` store reconstruction, 15s heartbeat + `304` Web UI polling, and native Herdr/`ssh -t` attach |

## References

- [Architecture Decision Records](https://github.com/architecture-decision-record/architecture-decision-record)
- [MADR template](https://github.com/architecture-decision-record/architecture-decision-record/tree/main/locales/en/templates/decision-record-template-of-the-madr-project)
