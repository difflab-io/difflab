# difflab-cli

A Bun command-line application with a local Difflab MCP server.

## Run

```bash
bunx @difflab/difflab-cli
```

## Local Projects

A Project can contain multiple GitHub repositories. Its key is the sole project identifier and directory name; there is no separate slug or UUID. By default, workspace-backed CLI commands target the remote Difflab API over HTTPS (`/api/*`); override `DIFFLAB_API_URL` for a self-hosted or local `difflab server up` instance, or set `DIFFLAB_MODE=local` without `DIFFLAB_API_URL` to open `~/.difflab/local.sqlite` directly in-process (migrating on first use and importing legacy `~/.difflab/difflab.sqlite` rows once). The CLI keeps repository artifacts separately under `~/.difflab/projects/<PROJECT_KEY>/<github-owner>--<github-repo>/`.

Create a Project, repeating `--repo` for each repository:

```bash
difflab project add <PROJECT_KEY> --name 'My Project' --repo https://github.com/org/repo
```

Then link a repository to the existing Project:

```bash
cd /path/to/existing/github-repository
difflab init <PROJECT_KEY>
```

The `project add` command requires a project key, name, and at least one repository. If any value is missing, it returns command guidance instead of prompting. `difflab init <PROJECT_KEY>` only links the current repository to an existing Project; it never creates one. The existing `difflab-cli` command is an alias for `difflab`.

Initialization requires a GitHub HTTPS or SSH origin and never creates a Git repository. It writes a tracked `difflab.yaml` containing only the Project key without staging it. The repo-root `.difflab` symlink points at the Project's per-repository artifact directory. Existing conflicting paths are never overwritten. Do not commit the symlink or SQLite files. A repository config copied to another machine needs explicit local setup; the read-only MCP tool will not import or repair it.

If initialization is interrupted, retry `difflab init <PROJECT_KEY>`; matching partial links and database rows can be reused, but conflicting paths require manual inspection. Do not delete the shared database to repair a repository link.

The `project_context({ cwd })` MCP tool inspects initialized repositories without creating files or applying migrations.

## Machine setup report

Inspect missing global prerequisites (`git`, `bun`, `npx`, and `gh` or `glab`), unpacked `~/.difflab/templates`, and global hooks without modifying disk or client configuration:

```bash
difflab setup
```

`difflab setup` ignores repository state because repository linking runs on demand through `difflab init`. When items are missing, the output prints manual installation hints and instructs an invoking coding agent to ask the user before installing dependencies or configuring `~/.difflab/hooks/{on-request-worktree,on-remote-delegation,on-merge}/HOOK.md`.

## MCP setup

After installing the CLI so `difflab-cli` is on your PATH, register it with the MCP clients you use:

```bash
difflab-cli mcp setup --client pi
difflab-cli mcp setup --client cursor --client codex
```

Clients are selected explicitly. Supported names: `pi`, `cursor`, `codex`, `claude-code`, and `claude-desktop`. Pi uses the shared `~/.config/mcp/mcp.json` file (through the Pi MCP adapter), Cursor uses `~/.cursor/mcp.json`, Codex uses its CLI, Claude Code uses its CLI with user scope, and Claude Desktop uses its platform-specific user config. These clients do **not** all read one common file. Setup adds Difflab only when absent, leaves other servers in place, and refuses to replace a conflicting `difflab` entry. Codex and Claude Code must have their CLIs installed if selected. Restart or reload the selected client after setup.

MCP clients launch `npx -y @difflab/difflab-cli mcp serve` over stdio, so no daemon or port is needed. Bun must be on the client's PATH.

## Document templates

List the available templates or scaffold a new document from one:

```bash
difflab-cli templates list
difflab-cli templates scaffold spec-driven-plan docs/plans first-plan.md --cwd /absolute/project/path
```

The CLI defaults `--cwd` to its current directory. The MCP server exposes `template_list({})` and `scaffold({"name":"spec-driven-plan","cwd":"/absolute/project/path","path":"docs/plans","filename":"first-plan.md"})`. Both interfaces take a hyphenated template name, a relative destination **directory** (`path`, or `.` for `cwd`), and a separate **filename**. MCP always requires an absolute existing `cwd`. Missing destination directories are created. Available names: `spec-driven-plan`, `software-architecture-design`, `architecture-decision-record`, `product-requirements-document`, `agents`, `code-review`, `code-review-rubric`, `planning-intent`, `ui-component-architecture`, `pull-request-description` (adapted from Diffpi's PR template), `flow-definition`, `flow-instance`, `exploration-summary`, `exploration-research`, `exploration-proposal`, `poc-readme`, `hook-definition`, `task`, `blame-report`, `root-cause`, `imported-flow`, `imported-artifact`, and `verification-report`.

Reviews scaffold `code-review` as `REVIEW.md` and `code-review-rubric` as `rubric.yaml` in `.difflab/reviews/YYMMDD-name`. The installed rubric is `~/.difflab/templates/code-review-rubric.yaml`. Fill its criterion results during the review. File-scoped criteria require a path-tagged result for every changed source file. Function findings can include `file:line` locations. Evidence guidance and review instructions stay in the review skill, outside the lean YAML template.

Use `difflab-cli templates scaffold agents . AGENTS.md --cwd /absolute/project/path` to start repository guidance. Fill the prompts with known rules and remove unused prompts. The template separates Hard Rules, Organization, Style, and Testing. Hard Rules name required task runners and repository tools. Organization separates directory layout from section headers, code ordering, and grouping within files. Review addressing saves explicit user repository rules immediately and marks inferred or uncertain rules with `[Proposed]`. It asks before reorganizing existing guidance to match the template and adapts the existing structure if permission is declined. It retains terse file-level organization rules and keeps guidance within 500 soft-wrapped source lines.

On first use, missing bundled templates and filled examples are copied to `~/.difflab/templates` and `~/.difflab/templates/examples`. Edit the installed templates to customize future documents. Later runs add missing files but never replace existing ones, even after an upgrade. Examples are for reference, not selectable templates. Copying is literal: prompts and placeholders are not substituted. An unknown name, missing or invalid source, unsafe path, symlink, or existing destination causes an error; destination files are never overwritten. The target directory must remain inside `cwd` and the filename must be a single file name without separators. The one symlink exception is an initialized repository's `.difflab` link to its own user project store: `templates scaffold spec-driven-plan .difflab/plans/YYMMDD-name PLAN.md --cwd /absolute/repo` works in Git worktrees as well. To restore a bundled default, move your installed copy aside before listing again.

The portable `skills/difflab-plan`, `skills/difflab-batch`, `skills/difflab-review`, `skills/difflab-verify`, `skills/difflab-dispatch`, `skills/difflab-flow`, `skills/difflab-hooks`, `skills/difflab-bdd`, `skills/difflab-writing-style`, `skills/difflab-explore`, `skills/difflab-adr`, `skills/difflab-poc`, `skills/difflab-blame`, `skills/difflab-rootcause`, `skills/difflab-import`, `skills/difflab-migrate`, `skills/difflab-attribution`, `skills/pr`, and `skills/git` directories contain natural-language agent workflows. Install each skill in your client's Agent Skills directory. The MCP-only `log_append({"path":"/absolute/physical/project-store/plans/YYMMDD-name","message":"Phase started","level":"info","event":"phase.started","phase":"phase-1"})` tool owns the `logs.jsonl` filename internally and creates an append-only UTC ISO-8601 JSONL progress log on first use; pass the physical artifact directory (legacy trailing `/logs.txt` or `/logs.jsonl` paths are also normalized automatically), not the `.difflab` symlink. There is no log CLI command; legacy `logs.txt` files remain readable and can optionally be converted on demand with `difflab migrate --logs` (`--check` for dry-run preview).

`difflab-dispatch` splits ready slices out of an open pull request through `on-request-worktree` or `on-remote-delegation` (`--remote`). It runs `plan new` (adding `## Automerge Checklist` to `PLAN.md`) and `plan go --commit`, opens and reviews the pull request, and merges only when diff-subset parity, module-wiring scope, pipeline integrity, and test coverage gates hold.

The [plan authoring guide](../../skills/difflab-plan/references/authoring.md) applies `difflab-writing-style` and `difflab-bdd`. It requires component/process/artifact visuals, compact interfaces, and a directory-grouped `[M/A/D/R]` repo tree at the start of `Consequences`. Add a `Testing` subsection with a behavior flowchart and a matching `[M/A/D/R]` BDD test tree (`given`/`when`/`then`) mapped to existing suites or clearly labeled manual acceptance checks. Keep expected commit and green-CI gates, including for `plan go --commit`. That flag permits scoped commits. Push requires separate authorization. Write `N/A.` when infrastructure stays unchanged. Source examples live in the skill's `references/examples/` and are not CLI templates.

The [review rubric](../../skills/difflab-review/references/rubric.md) follows written `AGENTS.md` rules, `difflab-writing-style`, and `difflab-bdd`. Existing patterns are context, not requirements. Flag material antipatterns even when nearby code shares them. Refactor unclear code at the scope needed. Prefer outside-in tests (`e2e` > `integration` > `unit`) with human-verifiable outputs, and scrutinize test suites against the component's behavior flowchart to propose BDD tree reorganizations (`given`/`when`/`then` with hoisted fixtures) when needed. Untested private functions alone are not findings. Keep whole reports and comments short (one sentence per comment ideally) and use simple English; prefer code snippets or diagrams over walls of text. State findings once and keep detailed coverage in YAML. Omit nitpicks and minor optimizations. Explicit security/performance focuses deepen those audits.

Reviews run in the current single agent without subagents or councils, keeping the selected frontier model regardless of vendor. `--adversarial` challenges all dimensions, including Security.

PR creation through `pr new`, create, open, or draft always scaffolds and fills the installed `pull-request-description` template before creating the request, then reads the saved body back. `Changes` must summarize behavior and design for human reviewers without dumping file trees, and `Validation` must present human-verifiable evidence (replays, screenshots, before/after payloads, pretty logs, or published verification reports; see bundled `examples/pull-request-feature.md` and `examples/pull-request-ui.md`) using forge-native uploads (`gh --attach` and GitHub PR Artifacts, or GitLab project uploads). `pr merge` watches post-merge CI and then invokes `~/.difflab/hooks/on-merge/HOOK.md` via `difflab-hooks` when registered. `pr merge --squash` selects a native forge squash merge before the operation. These are Agent Skill requests, not CLI subcommands.

For an upgrade, reinstall changed skills and reload the client. Back up and move aside only the installed templates/examples you want refreshed, then list templates again. For these changes, inspect `~/.difflab/templates/{spec-driven-plan,code-review}.md` and `examples/{plan-feature,plan-migration,review-change}.md`. Preserve customizations in backups and merge deliberately; never reset the whole directory. Older templates still work: skills add missing subsections to generated documents while preserving human content and existing phase completion state.

## Flow definitions and runs

`flow new <name>` and `flow go <name>` are Agent Skill requests, not CLI subcommands. The agent creates a definition once at `~/.difflab/flows/<name>.md`. It calls MCP `scaffold` with `cwd=<absolute home>/.difflab`, `path="flows"`, and `filename="<name>.md"`. Do not use `cwd=<home>,path=".difflab/flows"`: that route is for a repository project store. You can edit a definition before another run. A new run uses a fresh snapshot and does not alter old runs.

From an initialized repository, ask “flow go autospec with input 'Export monthly sales' --local”. The agent selects one branch and creates `.difflab/flows/YYMMDD-autospec/FLOW.md`. It keeps inputs, selected permissions, step checkboxes, and verified outputs for later steps in that file. A same-day path requires an explicit resume choice or a distinct run ID. The first unchecked step is the resume point. The physical project-store run directory receives UTC ISO-8601 JSONL progress entries through MCP `log_append` only (which resolves `logs.jsonl` internally). The definition remains unchanged.

`--local` removes remote steps before creating the run. `--commit` permits only an explicitly declared local commit step when passed, and never permits a push. Remote review needs separate permission and the review skill's forge checks. Plan and review skills still control their own operations; a flow cannot override them. Merge is not supported as a flow step. Example definitions live in `skills/difflab-flow/examples/`.

## Sandbox Runner (`difflab sandbox`)

Connect a local developer workstation or remote sandbox pod outbound to `apps/difflab-sandbox-api` over ConnectRPC with zero inbound ports and zero SSH:

```bash
# Local laptop runner executing jobs inside disposable local Docker containers
difflab sandbox up --sandbox=docker --sandbox-api-url http://127.0.0.1:8080 --org <org-id> --user-id <user-id>

# Ephemeral single-job mode (used inside remote k8s-job / agent-sandbox / docker pods)
difflab sandbox up --env remote --sandbox=host --once --sandbox-api-url http://difflab-sandbox-api:8080 --org <org-id>

# Stop a detached runner and force-clean any tracked local Docker job containers
difflab sandbox down
```

Local runners (`--env local`, `--sandbox=host|docker`) claim only jobs targeted at their own `(organization_id, user_id)`. Jobs with `target_user_id = NULL` (org-wide webhooks) route directly to remote sandboxes. Local Docker containers automatically strip control-plane secrets (`DATABASE_URL`, `OIDC_*`, `DIFFLAB_RUNNER_TOKEN`, `SANDBOX_*_SECRET`) and are force-removed on completion, `CancelJob`, `job.fenced`, or `difflab sandbox down`.

## Develop

```bash
mise run install
mise run test
mise run build
mise run run
bun src/index.ts mcp serve # stdio MCP server; a client starts this process
```

The package requires Bun 1.4.2 or later.
