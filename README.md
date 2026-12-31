# Difflab

Difflab helps an agent plan work, track progress, and review code. An agent is an AI assistant that follows your instructions. The command-line tool also serves MCP tools. MCP is the connection that lets an agent use Difflab tools.

## Before you start

Install Git, Node.js with `npx`, and Bun 1.4.2 or later. You need a Git repository with a GitHub origin (its remote address) for project setup. A pull request is a proposal to merge code on GitHub. For a remote pull request review, install `gh` and sign in with `gh auth login`.

## Install the command-line tool

```bash
npm install -g @difflab/difflab-cli
```

Confirm that the command works and inspect missing global prerequisites, unpacked templates, and hooks:

```bash
difflab --help
difflab setup
```

`difflab setup` is a read-only machine report. It tells you which dependencies or hooks are missing and directs your coding agent to ask before installing or configuring anything for you.

Connect the MCP server to Pi:

```bash
difflab mcp setup --client pi
```

Restart Pi after setup. For another supported client, replace `pi` with `cursor`, `codex`, `claude-code`, or `claude-desktop`. Setup changes the selected client's MCP configuration. It does not create a project or a plan.

## Install the agent skills

A skill is a set of instructions that tells an agent how to use Difflab. Install all Difflab skills globally with [`npx skills`](https://skills.sh/):

```bash
npx skills add difflab-io/difflab --all --global
```

Restart your agent so it loads the skills. `--all` installs every skill to all detected agents without prompts. Pass `--agent pi --skill '*' --global --yes` to target only Pi, or run `npx skills add difflab-io/difflab` without flags to choose interactively. If you test an unmerged checkout, run the command from that checkout and replace `difflab-io/difflab` with `.`. A GitHub install sees the skills on the repository's default branch. Planning init/new uses MCP `scaffold` when available and falls back to `difflab templates scaffold` when needed. Execution and review use MCP tools including `log_append`; if these are missing, update the CLI and register the selected client, then restart or reload it.

## Set up a repository

Create a Difflab project for a GitHub repository. Use a project key of 3 to 16 uppercase letters or digits that starts with a letter:

```bash
difflab project add MYAPP --name "My App" --repo https://github.com/my-org/my-app.git
cd /path/to/my-app
difflab init MYAPP
```

`difflab init` writes `difflab.yaml` and creates a local `.difflab` link to the project store. You can track `difflab.yaml` in Git. Do not commit the `.difflab` link or files in the project store. If the project already exists, run only `difflab init MYAPP` in the repository.

## Self-host with Docker Compose or Kubernetes

Pull the official multi-arch (`linux/amd64`, `linux/arm64`) non-root (`10001:10001`) OCI images from GitHub Container Registry:

```bash
docker pull ghcr.io/difflab-io/difflab-web:latest
docker pull ghcr.io/difflab-io/difflab-sandbox-runner:latest
```

Stable releases publish exact SemVer (`<major>.<minor>.<patch>`), floating minor (`<major>.<minor>`), floating major (`<major>`), and `latest` tags; prerelease `[publish-rc]` builds publish `<prerelease>` and `rc` tags without moving `latest` or stable major/minor tags.

To run `difflab-web` locally from source with PostgreSQL 16 (or bring-your-own PostgreSQL 15+ via `DATABASE_URL` and optional `DATABASE_DIRECT_URL` / `DIRECT_URL` for `LISTEN`/`NOTIFY`) and Apache-2.0 VersityGW object storage, use the repository's `docker-compose.yml`:

```bash
docker compose up --build
```

`apps/difflab-web/Dockerfile` builds `difflab-web` (web UI, API, and in-process Kubernetes sandbox orchestrator) and `difflab-sandbox-runner` (zero-SSH, zero-exposed-port runner for `k8s-job` and `kubernetes-sigs/agent-sandbox`). `difflab-web` defaults to JSONL wide-event logs (`DIFFLAB_LOG=info`, `DIFFLAB_LOG_FORMAT=jsonl`) with `x-request-id` correlation, exposes Kubernetes liveness (`GET /api/healthz`) and schema-checked readiness (`GET /api/readyz`) probes, drains cleanly on `SIGTERM`, and needs only a namespace-scoped Kubernetes `Role` on `difflab-sandboxes` with zero required Helm charts. Run `DIFFLAB_E2E_KIND=1 mise run e2e:kind` to verify both Kubernetes sandbox drivers end to end on a local `kind` cluster. See [the deployment architecture guide](docs/architecture/deployment.md) and [the environment reference](docs/environment.md) for the full 12-factor Kubernetes contract and GHCR tag policy.

## Use the skills

Ask your agent in chat. These phrases are skill requests, not `difflab` shell commands:

- “Plan init for an export feature.” The agent creates `INTENT.md` for you to fill in.
- “Plan a new export feature that writes CSV files.” The agent creates and fills `PLAN.md`.
- “Update the export plan to include retries.” The agent saves the prior plan under `revisions/`.
- “Plan go for export” or “Plan go for export --bg.” The agent executes the plan, verifies every phase boundary via `difflab-verify` into `.difflab/plans/YYMMDD-slug/evidence/phase-N-evidence.md`, and records progress.
- “Verify phase 1” or “Verify this diff --adversarial.” The agent directly opens and inspects human-verifiable artifacts (preferring fresh BDD suite outputs and running supplemental checks when gaps exist) and writes a structured verification report.
- “Review new --local.” The agent runs its own final verification pass into `evidence/review-evidence.md`, evaluates test verifiability and cheats, and writes local change requests in `REVIEW.md`.
- “Review new.” The agent runs checks, commits and pushes changes, opens or reuses a draft pull request, and publishes verified inline findings.
- “Review address.” The agent fixes requested changes, pushes the fix, and replies in each thread. It resolves only small, fully completed requests. It leaves questions, broad refactors, and reopened threads open.
- “Flow new autospec for CSV export with an optional remote review.” The agent creates a reusable definition, not a run.
- “Flow go autospec with input 'Export monthly sales' --local.” The agent freezes a local run before executing it.
- “Hooks register on-merge to run flow go autoreview.” The agent scaffolds `~/.difflab/hooks/on-merge/HOOK.md`.
- “Hooks invoke on-merge.” The agent runs the registered hook.
- “Dispatch libs/difflab-db from PR #18” or “Dispatch libs/difflab-db from PR #18 --remote.” The agent extracts the approved slice into an isolated worktree or remote session, runs review and continuous integration, automerges when parity and scope gates hold, and rebases the clean source worktree onto the updated base branch.
- “Explore new options for caching.” The agent saves research with external sources under `.difflab/explore/`.
- “Explore update caching with new evidence.” The agent saves the old research before it updates the findings.
- “ADR init for cache storage.” The agent creates `adr/NNNN-title/ADR.md`, with room for diagrams beside it.
- “ADR new for cache storage.” The agent fills the record. “ADR update 0001” revises one.
- “PoC init cache-test” or “PoC new compare cache stores.” The agent uses an isolated `poc/*` branch and records its base commit in the branch README.
- “PoC freeze.” The agent tags the experiment and asks before it deletes the local and remote branches.

Reviews run in the active single agent without subagents across all enabled rubric dimensions, retaining the selected frontier model regardless of vendor. Add `--adversarial` to challenge all dimensions, including Security. Plans and reviews apply `difflab-writing-style` (concise `/simple-english` prose, Mermaid/Draw.io diagrams, repository terminology, and `[M/A/D/R]` trees) and `difflab-bdd` (behavior flowcharts with converging state branches, `e2e` > `integration` > `unit` priority, and hierarchical `given`/`when`/`then` test trees). `--local` makes no remote changes and does not commit.

`pr new`, create, open, and draft always scaffold and fill the installed Difflab `pull-request-description` template before creation. Write a terse reviewer-focused summary in `Changes` without file-tree dumps, and present human-verifiable evidence in `Validation` using forge-native uploads (`gh --attach` and GitHub PR Artifacts, or GitLab project uploads). `pr merge` watches post-merge CI and then invokes `~/.difflab/hooks/on-merge/HOOK.md` via `difflab-hooks` when registered. `pr merge --squash` selects the forge’s native squash merge; it never merges first and cleans up history afterward.

Plans, reviews, and explorations live under `.difflab/plans/`, `.difflab/reviews/`, and `.difflab/explore/`. They are local project-store files. ADRs live in numbered directories under the tracked `adr/` directory. PoC branches replace the root README with the experiment README and provide mise tasks for build, tests, and each prototype. The skills require focused modules, simple code, and minimal examples; no forge merge gate is needed.

A flow definition lives at `~/.difflab/flows/<name>.md` and works from different initialized repositories. Edit it by hand before a new run. A run keeps its own frozen copy at `.difflab/flows/YYMMDD-<name>/FLOW.md` and records structured UTC JSONL progress inside its physical run directory via MCP `log_append` (legacy `logs.txt` files remain readable). If that path exists, the agent asks you to resume that exact unfinished run or choose another run ID. It never overwrites the file. The agent records results between steps and resumes at the first unchecked step. `--local` removes remote steps before the run starts. `--commit` permits only a declared local commit step when you pass it; it does not allow a push, review publication, or merge. Remote review needs separate permission and must pass the review skill's checks. No flow skill adds a `difflab flow` CLI command. See [the command-line guide](apps/difflab-cli/README.md) for template and MCP tool details, or browse the [skill instructions](skills/).

### PoC merge policy

PoC branches are experiments: freeze them as tags instead of merging them. The PoC workflow directs experiments to freeze; review-only PRs are allowed, and the PR skill has no PoC-specific interventions. Users remain responsible for merge decisions. No PoC-specific GitHub permissions, branch protections, or blocking Actions are required.

When upgrading from the former merge gate, remove only the required status check `Block PoC source branch` from any production-branch protection or active ruleset before removing its workflow. Keep unrelated required checks and protections.

After upgrading, reinstall the changed skills through the same skill installation command and reload your client. Existing user-wide templates are preserved as user-owned copies; compare `~/.difflab/templates/poc-readme.md` with the updated packaged template and apply its setup/tasks and code-map sections explicitly. The PoC skill requires these sections even when scaffolding an older template. To run the opt-in Promptfoo `difflab-verify` skill evaluation suite in zero-cost replay mode without touching the default `mise run e2e` suite, run `mise run e2e:skills` (or `mise run e2e:skills:record` to refresh recordings live).
