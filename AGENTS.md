# Repository Guidance

## Hard Rules

- Use the app's task runner. Run project tasks through its `mise.toml`; see the root `mise.toml` for workspace tasks.
- Use Premise to scaffold and manage this monorepo. See `premise.yaml` for project templates and providers.
- Structure version-to-version CLI store migrations under `apps/difflab-cli/src/migrations/` using a shared `defineStoreMigration` registry instead of adding ad-hoc migration blocks directly inside `src/commands/migrate.ts`.

## Organization

### Repository layout

- Follow the repository structure and package boundaries in `docs/architecture/index.md`.
- Keep `libs/utils` completely product-agnostic with zero references to Difflab or `DIFFLAB_*` environment variables; place app-specific logging and environment configuration in `apps/` or `libs/difflab-config`.
- Put reusable filesystem, date/time, network, process, OS, and other generic utilities in `src/extensions` or `libs/utils`. Reserve `*x` module names (`datex`, `fsx`, `gitx`, `jsonx`, `logx`, `netx`, `osx`, `pathx`, `processx`, `testx`, `zodx`) strictly for extensions—composite wrapper functions built on top of libraries, runtimes, or CLIs; name plain shared types and contract helpers without the `x` suffix (such as `utils/model`, `utils/dto`, `utils/format`). Keep runtime-agnostic extensions like `zodx`, `jsonx`, and `datex` free of `node:*` built-ins so browser bundles import them directly without splitting separate `*-shared.ts` files.
- Expose browser-safe `libs/utils` entry points under `src/client/` (`utils/client` and `utils/client/gitx`) as pure re-exports of internal runtime-agnostic modules (also re-exported by `utils/gitx`) so client bundles never import `node:*` built-ins without duplicating modules.
- Put persistence abstractions in `src/stores` (keeping store-specific error classes in the store's module), DB-backed catalog and table queries in `libs/difflab-db/src/queries/`, and domain orchestration in services.
- Define application-level exceptions in `src/errors.ts` and module-specific exceptions in their module. Throw standard JavaScript error types (`Error`, `TypeError`, `RangeError`) from generic `libs/utils` modules rather than defining custom exception subclasses there.
- Put general package-wide types in `src/types.ts` rather than mixing non-database types into database schema modules, and colocate module-scoped types alongside their functions instead of creating separate `types.ts` files.
- Keep one major model or entity per file, and keep package `src/index.ts` entry points limited to re-exports.
- [Proposed] Keep each adapter and runtime driver implementation in its own file.
- Keep `libs/ui` limited to generic, domain-agnostic UI primitives; place app-specific shell, widgets, and domain views inside `apps/difflab-web/src/lib/components`.
- Keep CLI command handlers (`src/commands/*.ts`) thin by delegating domain workflows (such as auth, sync, and workspace operations) to dedicated service modules with injected dependencies.
- Place composable SvelteKit server `Handle` hooks under `apps/difflab-web/src/lib/server/hooks/<domain>.ts` exporting `<domain>Hook` (for example `loggingHook` and `authHook`) and compose them via `sequence(...)` in `src/hooks.server.ts`; place Hono `/api/*` middleware under `apps/difflab-web/src/lib/server/api/middleware/<domain>.ts` exporting `<domain>Middleware`.
- Split SvelteKit server loaders under `apps/difflab-web/src/lib/server/` by domain (such as `workspace/`, `artifacts/`, and `auth/`) rather than combining unrelated loaders in one module.
- Place backend API services under `apps/difflab-web/src/lib/server/api/services/` (sliced by domain alongside `defineDTO` contracts and routes, keeping DTO modules split by domain such as `sandboxes.ts` and `flows.ts`), and colocate frontend `presenter.svelte.ts`, `view-models/` (split by entity using `defineViewModel` from `utils/view-model`), and feature types directly under `apps/difflab-web/src/lib/components/<feature>/`.
- [Proposed] Split `libs/difflab-config` schemas by configuration domain (repo manifest, server/env, credentials, and dedicated sandbox/runner config) instead of growing one monolithic `config.ts`.
- [Proposed] Keep reusable sandbox plumbing (such as provider env resolution and transport contracts) in `libs/difflab-sandbox` so `apps/difflab-web/src/lib/server/api/services/` holds only thin API service orchestration.
- [Proposed] Avoid database/persistence terms like `Record` on non-storage data types in gateway or transport libraries (for example use `ModelUsageData` and `HarnessSessionData`).
- [Proposed] Store evolving catalog and metadata registries (such as bot principals, harnesses, model pricing tables, and provider icons) in database-seeded tables rather than hardcoded TypeScript arrays.
- [Proposed] Avoid pass-through CLI command wrappers when `cli.ts` can invoke a service directly or register Commander subcommands from the command module.

### Project conventions

- Keep all repository documentation under the top-level `docs/` directory; keep `docs/architecture/` strictly for living system and package architecture documents (never dated refactor/project design docs), record significant architectural changes as numbered ADRs under `adr/`, and add an architecture document under `docs/architecture/<package>/index.md` for every new library or application following the `software-architecture-design` template and Difflab writing style.
- Add a public-API-only feature document under `docs/architecture/difflab-web/features/<feature>.md` (scaffolded from the `ui-component-architecture` Difflab template and indexed in `docs/architecture/difflab-web/index.md`) for every web app feature, documenting its exported components, view models, and presenter APIs.
- Use `loglayer` (`@loglayer/transport-logtape`) via generic `configureAppLogger` / `createAppLogger` in `libs/utils/src/logx.ts` for structured wide-event application logging (with app-specific root categories and `DIFFLAB_LOG*` env resolution in each app), and minimal `@logtape/logtape` loggers via `createLibLogger` in libraries without configuring sinks. Place structured debug logging at service boundaries and sparingly in complex libraries; never riddle pure functions or small utilities with log statements.
- Prefer provider-agnostic environment variables (such as `DIFFLAB_STORAGE_*` and `OIDC_*`) over provider-prefixed variable sets when multiple backends share the same configuration shape.
- Name code generation tasks `codegen` and `codegen:check` consistently with `format` and `format:check`.
- Avoid bespoke CLI scripts for maintenance tasks (such as database migrations) when a `mise` task suffices.
- [Proposed] Prefer battle-tested, actively maintained libraries over hand-rolled cryptography or wire-format implementations.

### TypeScript files

- After imports, group code under Constants, Types, API, and Helpers, in that order, when they apply.
- Put module-scoped error classes in Types.
- Declare explicit named types (for example `type DifflabEnv = z.infer<typeof difflabEnvSchema>`) in Types rather than using inline `z.infer<...>` in function signatures.

### Test files

- Group code under Setup, Tests, Cleanup, and Helpers, in that order, when they apply.
- Put setup hooks in Setup, cleanup hooks in Cleanup, and file-only helpers last in Helpers.

## Style

### Markdown

- Use soft wraps for Markdown prose. Keep each paragraph on one source line and let the editor wrap it for display.
- Keep line breaks that define code blocks, diagrams, file trees, tables, lists, and other Markdown structure.
- [Proposed] Keep skill and agent instructions imperative, terse, and instructional; do not write them as historical logs.
- [Proposed] Keep `SKILL.md` files brusque and focused on argument resolution, safety boundaries, and routing to `references/workflows/`; put step-by-step execution in `references/workflows/` and non-workflow reference specifications in `references/`.
- [Proposed] Write skill and workflow files in terse Simple English without Mermaid diagrams; reserve Mermaid diagrams for documentation, plans, and reviews.
- [Proposed] Keep skills DRY with bundled templates: state the general process and guidance in skill files, and instruct agents to follow the scaffolded template's instructions instead of repeating template sections, frontmatter fields, or placeholder details.

### TypeScript

- Keep module APIs thin. Expose only the operations callers need.
- Document every public class, function, type, and exported object with a concise JSDoc docstring.
- Make section divider comments 80 columns wide, using `//`, the section name, and trailing hyphens. Use the same format in test files.
- Use semantic exceptions for failures that callers need to catch and handle. Never swallow all exceptions blindly; narrow expected failures at the boundary (for example `ENOENT`/`ENOTDIR` via `hasErrorCode` in `utils/fsx` `*OrNull`/`*OrEmpty` helpers, or `Result` via `tryValidate`) and rethrow unexpected errors.
- Never use dynamic `await import(...)` unless lazy loading is strictly required; use static top-level ES imports.
- [Proposed] Name each package's base error class after the package (for example `DifflabConfigError`, `DifflabClientError`, `DifflabDbError`) and derive package-specific errors from it.
- Define plugin, provider, and adapter contracts with Vite-style `define*` factory helpers (for example `defineMuxAdapter`, `defineSandboxProvider`, `defineCodingHarnessAdapter`) and place shared `define*` contract builders under `src/core/` when a package defines multiple contracts; reserve class-based APIs with static factories (`withOptions(...)`, `open(...)`) for stateful clients, daemons, and storage handles, keeping transport clients decoupled from daemon or process lifecycle.
- Define persisted domain models with Zod schemas and `defineModel({ schema, methods })` (`utils/model`) so Kysely owns table row types directly (via `CamelCasePlugin`) without row-to-entity translation layers; uniformly colocate domain transformations, normalization, and serialized-column parsing as methods on models (`defineModel`) or DTO mappers (`defineDTO` from `utils/dto`) rather than scattering standalone helper functions. Prefer domain names such as `git-remotes` over `repositories` to avoid confusion with data-access repositories.

### Svelte and UI

- Group component base class strings and `cva` variants in `styles.ts` under a single component-scoped object (for example `appShellStyles`) instead of exporting flat class constants.
- Build view models and data transformations in domain services (with clearly defined types in `types.ts` or colocated with the service) so UI components stay presentation- and interaction-focused.
- Reserve `shell` naming strictly for `AppShell`; name feature container classes `page` (or compose Helical UI layout primitives).
- [Proposed] Give each chart its own focused component backed by `@tanstack/charts` (`@tanstack/charts/svelte`) with a concise explanation and typed view model instead of hand-rolling bespoke SVG chart markup or combining multiple charts into one monolithic component.
- [Proposed] Use sourced brand SVGs for agent and harness icons and brand-colored dots for models; avoid generic fallback glyphs when a brand SVG is available.
- Use `lucide-svelte` (matching `@cloudvoyant/helical-svelte`) for standard UI icons rather than hand-written inline `<svg>` markup, and extract custom brand or domain SVGs into dedicated icon components.
- Prefer `@cloudvoyant/helical-svelte` layout and navigation primitives (including nested `<SidebarProvider>` + `<Sidebar side="right" collapsible="offcanvas">` for right detail panels, plus `Col`, `Row`, `VStack`, `HStack`) and composable UI primitives in `libs/ui` (`InboxLayout`, `InboxList`, `InboxListToolbar`, `InboxListItem`, `InboxDetail`, `InboxContentToolbar`, `WidgetMenu`, `WidgetContent`, `WidgetService`) rather than introducing custom wrapper primitives or monolithic feature wrappers; compose feature-specific components under `apps/difflab-web/src/lib/components/<feature>/`.
- Keep UI components (including generic widgets in `libs/ui`) presentation-only by accepting pre-mapped view-model props; keep fetching, parsing, view-model mapping, and mutations in the presenter or query layer, and compose multi-part widgets from small subcomponents backed by `@cloudvoyant/helical-svelte` primitives.

## Testing

- Colocate unit tests in `.test.ts` files and integration tests in `.spec.ts` files.
- [Proposed] Name each colocated test file to match its source module filename (for example `blame-artifact.test.ts` beside `blame-artifact.ts`).
- Treat local CLI and stdio protocol tests as integration tests. Keep them beside the feature they exercise.
- Put tests that depend on external services in an `e2e` directory outside application and library source trees.
- Organize `e2e/` directories by app or library (`e2e/cli/`, `e2e/web/`, `e2e/migrations/`) and place shared helpers in `e2e/common/`.
- Never import application source internals in `e2e/` tests; exercise only public client boundaries (CLI subprocess, HTTP API, or browser UI) and retain inspectable logs under `e2e/outputs/`.
- Prefer ready-made, actively maintained test-double libraries (such as `oauth2-mock-server`) over hand-rolled protocol servers in E2E helpers.
- Keep each test readable with separate Arrange, Act, and Assert steps.
- Put generic shared test utilities in `src/extensions`.
- Do not test the structure of static assets or templates, the test apparatus itself, or write regression tests for changes introduced within the same changeset or for alpha projects without users.
- [Proposed] Avoid adding permanent E2E specs for temporary CI or release bridge hooks slated to move upstream (such as Premise); verify them via direct dry-run commands during PR verification instead.
- Do not write unit tests for trivial utilities; cover them through outside-in E2E or integration tests instead.
- Organize tests in BDD/Gherkin style with nested `given`/`when`/`then` (`describe`/`it`) clauses and shared `beforeAll` setup so coverage reads like a specification from the client's perspective; flip `given`/`when` when it yields a terser, denser tree.
- Never group multiple distinct acts or behaviors into one monolithic test; keep each `it` focused on one clear outcome with small assertions.
- Name tests after user or domain behavior rather than internal helper names or chains of endpoints.
- Prefer outside-in E2E and integration tests (`e2e` > `integration`) in BDD/Gherkin style; avoid stepping below integration into unit tests unless isolated algorithmic complexity cannot be verified cleanly at higher layers.
- [Proposed] Prefer human-verifiable test outputs for end-to-end and integration tests, such as snapshots, test logs, or JSON request/response outputs.
- [Proposed] Matrix shared E2E specs across target environments (`local`, Compose, `kind`, hosted) through a shared harness in `e2e/common/` instead of duplicating app checks in separate per-environment spec files; keep only runtime-specific cluster assertions in narrow driver blocks.
- [Proposed] Extend or parametrize existing sandbox E2E suites (such as `e2e/web/k8s-kind.spec.ts`) across providers and runner images rather than creating standalone spec files per provider or image variant.

## Verification

- Before claiming end-to-end workflow, runner, sandbox, or web orchestration changes work, run the live opt-in E2E suites against real local infrastructure (`DIFFLAB_E2E_LIVE_LLM=1` in local-only SQLite mode and Docker self-hosted mode with real coding-agent LLM runs) in addition to standard CI checks.
- Inspect the generated real logs, JSON API snapshots, and Playwright screenshots under `e2e/outputs/` (confirming non-zero LLM token usage, clean status transitions, and zero server or console errors) rather than relying solely on deterministic mocked or shell-only checks.
- Verify interactive project, workspace, and scope selection in the live web UI via inspected Playwright screenshots proving that switching selectors updates rendered views (`Plans`, `Reviews`, `Flows`, and `Metrics`) accurately with zero browser or server errors.
- Verify analytics by hydrating and migrating real data from global `~/.difflab` into an isolated local dev store (`mise run store:import`, never mutating `~/.difflab`) and inspecting Playwright screenshots proving `Metrics -> Analytics` and `Metrics -> Data` render real hydrated charts and tables cleanly.
- Verify both local and Docker-based test flows live (local CLI/runner smoke flow plus Docker Compose self-hosted flow) demonstrating template unpacking, plan and flow scaffolding, artifact syncing, and impact metrics without mutating `~/.difflab`.
- For changes consumed by `difflab-io`, coordinate with the tandem `difflab-io` deployment to run the live opt-in hosted E2E suite against preview environments before merging and against `dev` after merging.

### Regression Testing

- At every PR boundary, write a separate baseline regression verification report using `verification-report` (`kind: regression`, saved at `evidence/regression-testing.md`, or `evidence/phase-N-regression.md` when phases map to separate PRs) backed by live inspected artifacts—never CI-only replays.
- For this repository, minimum live baseline regression coverage must demonstrate all of the following without mutating `~/.difflab`:
  - **Read-only UI screenshots across every primary tab:** Render `Home`, `Plans`, `Reviews`, `Flows`, `Metrics -> Analytics`, and `Metrics -> Data` against an isolated local dev store hydrated and migrated from `~/.difflab` via `mise run store:import`, confirming real hydrated charts and tables render cleanly.
  - **Interactive selector switching:** Inspect Playwright screenshots proving that switching project, workspace, and scope selectors updates rendered `Plans`, `Reviews`, `Flows`, and `Metrics` views accurately with zero console or page errors.
  - **Local and self-hosted smoke flows:** Run both a live local smoke flow and a live Docker Compose self-hosted flow demonstrating template unpacking, plan and flow scaffolding, artifact syncing (including multi-tenant cross-org `flow_runs` isolation), and impact metrics.
