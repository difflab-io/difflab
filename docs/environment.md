# Environment Configuration

Difflab centralizes path and environment variable parsing in `libs/difflab-config` and shared LogTape configuration in `libs/utils/src/logx.ts` to separate daily-driver user state (`~/.difflab`), worktree development state (`<worktree>/.tmp/difflab-home`), retained end-to-end test directories (`e2e/outputs/`), and hosted PostgreSQL deployments.

## State Directories and SQLite Coexistence

```text
~/.difflab/                             default when DIFFLAB_HOME is unset
├── difflab.sqlite                      untouched v0.13.0 database (read-only seed source)
├── local.sqlite                        v2 SQLite database used in local mode (WAL)
├── templates/                          installed document templates and examples
└── workspaces/<KEY>/<repo-slug>/       plans, reviews, explorations, and flows
```

When `DifflabDb.open` creates `local.sqlite` for the first time and `difflab.sqlite` exists in the same directory, it opens `difflab.sqlite` read-only through `libs/difflab-db-legacy`, imports existing projects as workspaces once, and leaves `difflab.sqlite` untouched so older `v0.13.0` CLI or MCP binaries continue working safely. Existing `~/.difflab/projects/` directories migrate automatically in-process to `~/.difflab/workspaces/` with a relative compatibility symlink.

## Variables

### CLI and Client SDK (`libs/difflab-config`, `libs/difflab-client-ts`)

By default, workspace-backed CLI commands (`workspace list`, `init`, and MCP `workspace_context`) target the remote Difflab API (`https://app.difflab.io`). Override `DIFFLAB_API_URL` to point at a self-hosted or local `difflab server up` instance, or set `DIFFLAB_MODE=local` without `DIFFLAB_API_URL` to use `$DIFFLAB_HOME/local.sqlite` directly offline. Local-only commands (`setup`, `templates`, `scaffold`, `log_append`, `mcp`) always work offline without a server.

| Variable | Default | Purpose |
| --- | --- | --- |
| `DIFFLAB_HOME` | `~/.difflab` | State directory for `local.sqlite`, `templates/`, and `workspaces/`. Root `mise.toml` sets this to `{{config_root}}/.tmp/difflab-home` inside repository checkouts. |
| `DIFFLAB_API_URL` | `https://app.difflab.io` (unless `DIFFLAB_MODE=local`) | HTTP JSON API base URL. Override this to target a self-hosted deployment or a local `difflab server up` server. |
| `DIFFLAB_API_TOKEN` | unset | Bearer token sent in `Authorization: Bearer <token>` when calling an authenticated `/api/*` server. |
| `DIFFLAB_ORG` | unset | Organization identifier/handle (`1..64` characters) sent in `x-difflab-org` when calling an authenticated `/api/*` server. (`DIFFLAB_WORKSPACE` remains a deprecated fallback until `DIFF-333`.) |
| `DIFFLAB_MODE` | `cloud` if `DATABASE_URL` is set, else `local` | Set `DIFFLAB_MODE=local` without `DIFFLAB_API_URL` for direct offline `local.sqlite` access in the CLI. |
| `DIFFLAB_LOG` | `warning` (`cli`), `info` (`web`) | LogTape level threshold (`debug`, `info`, `warn`, `warning`, `error`, or `fatal`) written to `stderr` so `stdout` stays clean for CLI and MCP output. |

### Web Server (`apps/difflab-web` and `difflab server up`)

Running `difflab server up` launches the embedded `difflab-web` server on `127.0.0.1` with no auth (`DIFFLAB_AUTH_PROVIDER=local`) and `$DIFFLAB_HOME/local.sqlite` by default. Setting auth or database environment variables below automatically enables `token` or `oidc` authentication and PostgreSQL.

| Variable | Default | Purpose |
| --- | --- | --- |
| `DIFFLAB_MODE` | `cloud` if `DATABASE_URL` is set, else `local` | Selects `local` (SQLite) or `cloud` (PostgreSQL). |
| `DATABASE_URL` | unset | PostgreSQL connection URL (`postgres://...`). Required in `cloud` mode and CI `migrate` runs. |
| `DIFFLAB_AUTH_PROVIDER` | `oidc` if `OIDC_ISSUER_URL` is set, `token` if `DIFFLAB_API_TOKEN` is set or `mode=cloud`, else `local` | Selects `local` (loopback auth bypass), `token` (Bearer + workspace), or `oidc` (OIDC session cookies + Bearer). |
| `DIFFLAB_API_TOKEN` | unset | Shared secret verified in constant time against `Authorization: Bearer <token>`. Required in `cloud` + `token` mode; missing values abort startup before port binding. |
| `OIDC_ISSUER_URL`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `SESSION_SECRET` | unset | Generic OpenID Connect configuration required when `DIFFLAB_AUTH_PROVIDER=oidc`. |
| `DIFFLAB_MIN_CLIENT_VERSION` | `0.1.0` | Minimum CLI semver accepted on `/api/*`; older clients receive `426 Upgrade Required`. |
| `DIFFLAB_LATEST_CLIENT_VERSION` | `0.1.0` | Advertised in `x-difflab-latest-client-version` so remote CLIs print a non-blocking update notice on `stderr`. |
| `HOST` | `127.0.0.1` | Interface address bound by `difflab server up` or `adapter-node`. |
| `PORT` | `0` (`local`) or `8787` (`cloud`) | TCP port bound by `difflab server up` or `adapter-node`. |
| `DIFFLAB_STORAGE_PROVIDER` | `none` | Object storage backend for remote sync: `none`, `s3` (self-hosted S3/MinIO/R2), or `gcs` (SaaS). |
| `DIFFLAB_S3_BUCKET` | unset | S3 bucket name (required when `DIFFLAB_STORAGE_PROVIDER=s3`). |
| `DIFFLAB_S3_REGION` | `us-east-1` | S3 region for SigV4 signing. |
| `DIFFLAB_S3_ENDPOINT` | unset | Custom S3-compatible endpoint URL (MinIO, RustFS, R2, or local emulator). |
| `DIFFLAB_S3_ACCESS_KEY_ID` | unset | S3 access key ID (required when `DIFFLAB_STORAGE_PROVIDER=s3`). |
| `DIFFLAB_S3_SECRET_ACCESS_KEY` | unset | S3 secret access key (required when `DIFFLAB_STORAGE_PROVIDER=s3`). |
| `DIFFLAB_S3_FORCE_PATH_STYLE` | `true` when endpoint set | Force path-style S3 URLs (`true` or `false`). |
| `DIFFLAB_GCS_BUCKET` | unset | Google Cloud Storage bucket name (required when `DIFFLAB_STORAGE_PROVIDER=gcs`). |
| `DIFFLAB_GCS_PROJECT_ID` | unset | Optional GCP project ID for GCS V4 signed URLs. |
| `DIFFLAB_GCS_CLIENT_EMAIL` | unset | Optional service account email for GCS V4 signed URLs (falls back to ADC). |
| `DIFFLAB_GCS_PRIVATE_KEY` | unset | Optional service account private key for GCS V4 signed URLs. |
