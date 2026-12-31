# Difflab End-to-End Tests

Outside-in end-to-end (E2E) tests exercise `difflab-web` `/api/*`, `difflab-cli`, and the `stdio` Model Context Protocol (MCP, a standard JSON-RPC protocol for coding agents) server as real OS subprocesses. Every test isolates `DIFFLAB_HOME` from `~/.difflab` and retains its output directory on disk after both passing and failing runs so you can inspect logs, SQLite files, symlinks, and scaffolded plans directly.

## Layout

```text
e2e/
├── common/
│   ├── test-harness.ts          per-test directory setup, subprocess runners, and PGlite socket helper
│   ├── mock-oidc.ts             in-process mock OIDC/OAuth provider for local cloud-mode auth tests
│   ├── oidc-e2e-auth.ts         provider-agnostic /cli/login loopback auth and lifecycle helpers
│   └── fixtures.ts              legacy v0.13.0 SQLite seeder and Git repository/worktree builders
├── api/
│   ├── migrations.spec.ts       local SQLite auto-migration, one-shot legacy seed, and PostgreSQL migrate
│   ├── auth.spec.ts             cloud Bearer token + x-difflab-workspace gates vs local loopback mode
│   ├── project-service.spec.ts  /api/projects and /api/projects/:key/repositories JSON endpoints
│   └── versioning.spec.ts       header version negotiation, 426 gate, and GET /api/openapi.json
├── cli/
│   ├── help.spec.ts             bare difflab, --help, and --version without creating local.sqlite
│   ├── projects.spec.ts         local SQLite and remote DIFFLAB_API_URL project commands
│   ├── server.spec.ts           embedded difflab server up default no-auth and token auth
│   ├── init.spec.ts             repository linking, .difflab symlinks, Git excludes, and worktrees
│   ├── templates.spec.ts        template installation, scaffolding, and path/overwrite guards
│   └── mcp.spec.ts              mcp setup and all four stdio MCP tools
├── migrations/
│   ├── fixtures/                recorded agy CLI session transcripts for deterministic replay
│   ├── helpers/                 published old-CLI installer, stdio MCP client, recorded agy mock, and before/after snapshots
│   ├── local-upgrade.spec.ts    real published old difflab CLI -> migration -> repeated MCP/CLI ops with before/after artifacts
│   ├── migrate.spec.ts          difflab migrate --check, local upgrade, --push mismatch blocking, --map remap, and personal-org push
│   └── cutover.spec.ts          two-worktree seamless upgrade and local-to-remote org cutover journeys
├── skills/                      opt-in Promptfoo E2E suite for difflab-verify (excluded from default mise run e2e)
│   ├── fixtures/                isolated fixture repos (bdd-pass, mocked-cheat, missing-bdd, uninspectable-media, narrow-no-baseline)
│   ├── recordings/              committed zero-cost CI replay recordings
│   ├── promptfooconfig.yaml     deterministic replay assertions ($0 CI-safe)
│   ├── promptfooconfig.live.yaml live/record assertions with optional llm-rubric checks
│   └── provider.ts              Promptfoo exec provider supporting replay, live, and record modes
└── outputs/<suite>/<spec>/<test-slug>/   retained git-ignored artifacts per test
    ├── cli.log                  CLI commands, exit codes, stdout/stderr, and MCP JSON-RPC payloads
    ├── api.log                  difflab-web startup events and wide-event HTTP JSONL logs
    ├── difflab-home/            isolated DIFFLAB_HOME (local.sqlite, templates/, projects/<KEY>/<slug>/)
    └── workspace/               Git repositories, worktrees, difflab.yaml, .difflab, and PLAN.md files
```

## Running Tests

| Task | Command | Purpose |
| --- | --- | --- |
| Full E2E suite | `mise run e2e` | Run all `e2e/web`, `e2e/cli`, and `e2e/migrations` specs. |
| Web suite | `mise run e2e:web` | Run `/api/*` JSON, versioning, auth, and migration specs. |
| CLI suite | `mise run e2e:cli` | Run CLI subcommand and `stdio` MCP specs. |
| Migrations suite | `mise run e2e:migrations` | Run published old-CLI upgrade specs with retained `before/` and `after/` artifact snapshots. |
| Smoke check | `mise run e2e:smoke` | Run fast help, projects, and project-service smoke specs. |
| List specs | `mise run e2e:list` | Print all E2E `.spec.ts` files. |
| Kubernetes `kind` E2E | `DIFFLAB_E2E_KIND=1 mise run e2e:kind` | Opt-in real `kind` cluster suite (`e2e/web/k8s-kind.spec.ts`) verifying non-root OCI images, zero-CRD `k8s-job`, `kubernetes-sigs/agent-sandbox` `v1beta1` (PVC hibernate/resume, phase-boundary `difflab sync`, cancel, idle TTL GC), optional live LLM flow (`DIFFLAB_E2E_LIVE_LLM=1`), Playwright screenshots, and post-teardown zero-orphan `kubectl` checks. |
| Sandbox runner `mise` E2E | `DIFFLAB_E2E_SANDBOX_RUNNER=1 mise run e2e:sandbox-runner` | Opt-in non-root container suite (`e2e/web/sandbox-runner-mise.spec.ts`) verifying `difflab-sandbox-runner` runs as UID `10001:10001` on Debian Slim (`glibc`) with zero `sshd`, zero exposed ports, preinstalled `mise`, and non-interactive `mise install` from `/workspace/mise.toml`. |
| Skill verify evals (CI replay only) | `mise run e2e:skills` | Run opt-in Promptfoo `difflab-verify` evals in zero-cost replay mode from `e2e/skills/recordings/` (CI regression check only—never use replay for live verification; excluded from `mise run e2e`). |
| Skill verify evals (live / record) | `mise run e2e:skills:live` / `mise run e2e:skills:record` | Run `difflab-verify` live against a coding agent CLI (`DIFFLAB_SKILL_EVAL_AGENT=claude\|codex\|agy\|opencode`) for real live verification and optionally refresh committed CI recordings. |
| Install Playwright Chromium | `mise run //e2e/web:playwright:install` | Install headless Chromium for `e2e/web/ui-browser.spec.ts` (falls back to system Chrome in CI). |

## Playwright Browser UI & Deployed Preview Tests

`e2e/web/ui-browser.spec.ts` runs real headless Chromium checks with zero external infra by default (spawning a local SQLite `difflab-web` instance to verify sidebar visibility, Mermaid SVG rendering, Shiki CodeBlock, Inbox toolbars, right WidgetSidebar, `/user/profile` Sync Status, and zero hydration/console errors, retaining screenshots under `e2e/outputs/web/ui-browser/`).

When `DIFFLAB_E2E_BASE_URL` is set, the same spec also verifies the deployed `/` Alpha landing page and authenticated UI using infra-agnostic env vars so `difflab-io` (Kinde + AgentMail) or Docker Compose (Dex) can run it without provider-specific code:

- `DIFFLAB_E2E_BASE_URL` — target deployment origin (e.g. `http://localhost:4878` or a Vercel preview URL).
- `DIFFLAB_E2E_COOKIE` (or `DIFFLAB_E2E_USER1_COOKIE`) — pre-authenticated `Cookie` header (for Kinde + AgentMail or any external OIDC login wrapper).
- `DIFFLAB_E2E_OIDC_EMAIL` + `DIFFLAB_E2E_OIDC_PASSWORD` — standard username/password OIDC credentials (used with Dex in Docker Compose when no cookie is provided).
- `DIFFLAB_E2E_BYPASS_HEADER` + `DIFFLAB_E2E_BYPASS_VALUE` — optional preview protection bypass header.

### Provider-Agnostic OIDC Loopback Auth Helper

Self-hosted deployments and CI harnesses using any OIDC provider (Dex, Keycloak, Okta, Auth0, Authentik, or custom identity providers) can import `e2e/common/oidc-e2e-auth.ts` to acquire both a CLI Bearer JWT (`credentials.json`, `0600`) and Better Auth browser session cookies (`storageState.json`, `0600`) in one headless Playwright run:

- `authenticateViaCliLoopback(options)` — validates `credentials.json` reuse against `/api/health` via `difflab-client-ts`, starts a localhost loopback callback server, opens `/cli/login?callback=...&state=...`, invokes your provider-specific `completeIdpLogin(page)` callback, claims a personal workspace handle on first login when `onboarding-claim-handle` appears, and persists both credential files in an isolated `DIFFLAB_HOME`.
- `buildCookieHeaderFromStorageState(storageState, targetUrl)` — serializes matching browser session cookies into a `Cookie` header for `DIFFLAB_E2E_COOKIE`.
- `ensureRemoteWorkspace(options)` — verifies or creates the target workspace and links its Git repository via `difflab-client-ts` (`/api/workspaces`).
- `cleanupRemoteRunners(options)` — removes temporary runners (and optional webhook trigger rules) via `difflab-client-ts` (`/api/sandboxes/overview`, `/api/sandboxes/runners/{runnerId}`) with an optional explicit handle allowlist guard.

`e2e/web/oidc-e2e-auth.spec.ts` exercises this full browser loopback, onboarding claim, session reuse, workspace setup, and runner cleanup flow against a local `difflab-web` cloud server and `oauth2-mock-server` (`startMockOidcServer`).

## Inspecting Retained Test Directories

Each test recreates `e2e/outputs/<suite>/<spec>/<test-slug>/` before running, stops spawned background processes in `afterEach`, and leaves all files intact. Change into any test directory after a run to inspect its artifacts:

```sh
cd e2e/outputs/cli/init/init--write-config-symlink-exclude-and-link-origin
cat cli.log
cat api.log
ls -la workspace/repo/.difflab/plans/261119-demo/PLAN.md
```
