# Development Guide

This monorepo uses `mise` for tool pinning and task execution and Premise (`premise.yaml`) for project scaffolding. Always run workspace and package tasks through `mise` rather than invoking global binaries directly.

## Worktree Isolation

Root `mise.toml` sets `DIFFLAB_HOME = "{{config_root}}/.tmp/difflab-home"`. Any command run under `mise` inside a checkout or linked Git worktree stores its SQLite database and templates inside `.tmp/difflab-home/` (git-ignored) and never reads or modifies `~/.difflab`. Automated test helpers also call `assertIsolatedTestHome()` from `libs/utils/src/testx.ts` to block accidental writes to `~/.difflab`.

## Common Tasks

| Goal                                                   | Command                            |
| ------------------------------------------------------ | ---------------------------------- |
| Install tools and workspace packages                   | `mise install && mise run install` |
| Build all apps and libraries                           | `mise run '//...:build'`           |
| Lint and type-check workspace + verify OpenAPI codegen | `mise run '//...:lint'`            |
| Check formatting across workspace                      | `mise run '//...:format:check'`    |
| Run all unit, integration, and E2E tests               | `mise run '//...:test'`            |
| Run only end-to-end suites (`e2e/web` + `e2e/cli`)     | `mise run e2e`                     |
| Run local web dev server against `~/.difflab`          | `mise run //apps/difflab-web:dev live` |
| Run CLI against isolated, `~/.difflab`, or Compose     | `mise run //apps/difflab-cli:run -- [local\|live\|compose] <args>` |
| Start/stop local self-hosted Compose stack             | `mise run //apps/difflab-web:compose:up` / `compose:down` |

## OpenAPI Code Generation

`apps/difflab-web/src/lib/server/api/schemas.ts` and `openapi.ts` are the source of truth for `/api/*` request/response schemas. After editing any `/api/*` schema or route contract, regenerate `apps/difflab-web/openapi.json` and the private client types (`libs/difflab-client-ts/src/gen/openapi.d.ts`):

```sh
mise run //apps/difflab-web:codegen
```

`mise run //apps/difflab-web:lint` executes `codegen:check` to ensure committed OpenAPI files match the Zod route schemas.

## Database Migrations

- **Local SQLite (`local` mode):** Running any local CLI command with `DIFFLAB_MODE=local` (or starting `difflab server up` in `local` mode) invokes `DifflabDb.open`, which creates `$DIFFLAB_HOME/local.sqlite` when absent, applies `shared` migrations automatically, and imports projects once from sibling `difflab.sqlite` if present.
- **Cloud PostgreSQL (`cloud` mode and CI):** `difflab-web` never auto-migrates PostgreSQL at server startup. Run `mise run //libs/difflab-db:migrate` against `DATABASE_URL` before deploying:

```sh
DATABASE_URL="postgres://user:pass@host:5432/difflab" mise run //libs/difflab-db:migrate
```

## Inspecting End-to-End Test Outputs

Running `mise run e2e` (or `mise run e2e:api` / `mise run e2e:cli`) creates deterministic per-test directories under `e2e/outputs/<suite>/<spec>/<test-slug>/` and keeps them on disk after passing and failing runs:

```sh
mise run e2e
cd e2e/outputs/cli/init/when-running-difflab-init--write-difflab-yaml-symlink-exclude-and-link-origin
cat cli.log      # exact CLI invocations, working directories, exit codes, stdout, stderr
cat api.log      # difflab-web LogTape JSONL wide-event request and startup logs
ls -la difflab-home/ workspace/
```

See [../e2e/README.md](../e2e/README.md) for the full E2E directory layout and smoke commands.

## Local Development Modes

Both `difflab-web` and `difflab-cli` support three local development modes through `mise`:

| Mode | Storage & Auth | Web command | CLI command |
| --- | --- | --- | --- |
| **Isolated (`local`, default)** | Worktree-scoped `.tmp/difflab-home/local.sqlite` + local filesystem (never touches `~/.difflab`) | `mise run //apps/difflab-web:dev` | `mise run //apps/difflab-cli:run -- <args>` |
| **Live (`live`)** | Your real `~/.difflab` store (SQLite + local filesystem, loopback bypass) | `mise run //apps/difflab-web:dev live` | `mise run //apps/difflab-cli:run -- live <args>` |
| **Self-hosted (`compose`)** | Docker Compose PostgreSQL 16 + RustFS S3 + Dex OIDC (`http://localhost:4878`) | `mise run //apps/difflab-web:compose:up` | `mise run //apps/difflab-cli:run -- compose <args>` |

When using `//apps/difflab-cli:run -- compose ...`, the task runs from your current working directory, points `DIFFLAB_API_URL` at `http://localhost:${DIFFLAB_WEB_PORT:-4878}` with the dev Bearer token, and automatically resolves `DIFFLAB_USER_ID` and `DIFFLAB_ORG` from the Compose PostgreSQL container if unset. For example, from any repository with a `difflab.yaml` and `.difflab/` artifacts:

```sh
mise run //apps/difflab-cli:run -- compose workspace list
mise run //apps/difflab-cli:run -- compose sync --dry-run
mise run //apps/difflab-cli:run -- compose sync
```

## Local self-hosted validation (Docker Compose)

To validate full cloud OIDC auth, PostgreSQL RLS, S3 presigned sync, and the read-only PRD UI locally before deploying to `difflab-io`, start the self-hosted Compose stack in `apps/difflab-web/`:

```sh
mise run //apps/difflab-web:compose:up
# When finished, stop and remove containers and volumes:
mise run //apps/difflab-web:compose:down
```

The stack starts PostgreSQL (`:5432`), runs database migrations, boots RustFS S3-compatible storage (`:9000`, console `:9001`), boots Dex OIDC (`:5556`, pre-seeded with `alice@example.com` and `bob@example.com`, password `password`), and serves `difflab-web` at `http://localhost:4878` (override with `DIFFLAB_WEB_PORT`). Automated E2E tests (`mise run e2e`) use `PGlite` and an in-process S3 emulator writing to `e2e/outputs/<suite>/<spec>/<slug>/s3-store/`.
