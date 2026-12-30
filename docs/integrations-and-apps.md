# GitHub and Linear App Integrations

Difflab uses a **GitHub App** (`difflab[bot]`) and a **Linear OAuth2 App** (`actor=app`) so automated sandbox flows can clone repositories, push branches, open PRs, post reviews, and comment on issues under a dedicated bot identity without consuming human seats.

## How it works (SaaS vs. Dev vs. Self-Hosted)

```mermaid
flowchart TD
  App["One Difflab App Pair (GitHub App + Linear OAuth2 App)"] --> Mode{"Deployment"}
  Mode -->|"Hosted SaaS (difflab-io)"| Public["Public App: customers click Connect -> per-org installation_id / workspace token"]
  Mode -->|"Dev / E2E Testing"| Private["Private difflab-dev App: installed only on difflab-io/difflab-e2e"]
  Mode -->|"Self-Hosted"| Self{"Self-hoster choice"}
  Self -->|"Full bot identity"| OwnApp["Register own private GitHub / Linear App"]
  Self -->|"Inbound webhooks only"| Manual["Manual per-org webhook URL (/api/webhooks/:provider/:id)"]
```

- **GitHub App (not an OAuth App):** Registering a GitHub App automatically creates `difflab[bot]` with its own avatar and short-lived (1-hour) installation tokens (`ghs_...`). A plain GitHub OAuth App acts only as a human user and never gets a `[bot]` identity.
- **Linear OAuth2 App (`actor=app`):** Authorizing with `actor=app` creates a dedicated `Difflab` app actor in the customer's workspace that supports `@Difflab` mentions, issue assignments, and bot comments without a human seat.
- **Multi-tenant isolation:** In hosted SaaS, one public app serves all customers—each customer installation gets an isolated `installation_id` (GitHub) or workspace OAuth token (Linear) bound to their Difflab `organization_id` in `webhook_integrations` ([ADR 0005](../adr/0005-inbound-webhooks-linear-and-github/ADR.md)).

## 1. Create the GitHub App (`difflab-dev` or `difflab`)

Open **https://github.com/organizations/difflab-io/settings/apps/new** and configure:

| Field | Dev (`difflab-dev`) | Prod (`difflab`) |
| --- | --- | --- |
| **GitHub App name** | `difflab-dev` | `difflab` |
| **Homepage URL** | `https://dev.difflab.io` (or preview URL) | `https://app.difflab.io` |
| **Callback URL** | `<BASE_URL>/api/integrations/github/callback` | `https://app.difflab.io/api/integrations/github/callback` |
| **Webhook URL** | `<BASE_URL>/api/webhooks/github` | `https://app.difflab.io/api/webhooks/github` |
| **Webhook secret** | Output of `openssl rand -hex 32` | Output of `openssl rand -hex 32` |
| **Visibility ("Where can this GitHub App be installed?")** | **Only on this account** | **Any account** |

**Repository permissions:**

- **Contents:** Read and write (clone, push branches/commits)
- **Pull requests:** Read and write (open PRs, inline reviews, replies)
- **Issues:** Read and write (issue comments, labels)
- **Checks** and **Commit statuses:** Read-only (observe CI)
- **Metadata:** Read-only (required by GitHub)

**Subscribe to events:** `Pull request`, `Pull request review`, `Pull request review comment`, `Issue comment`, `Issues`, `Check suite`.

**After creating the app:**

1. Click **Generate a private key** to download the `.pem` file.
2. Click **Install App** -> select `difflab-io` -> choose **Only select repositories** -> pick `difflab-io/difflab-e2e` (for `difflab-dev`).
3. Store the credentials in GCP Secret Manager (hosted `difflab-io`) or your deployment `.env` (self-hosted):

```bash
GITHUB_APP_ID="<numeric-app-id>"
GITHUB_APP_CLIENT_ID="<client-id>"
GITHUB_APP_PRIVATE_KEY="<contents-of-private-key.pem>"
GITHUB_WEBHOOK_SECRET="<32-byte-hex-secret>"
```

## 2. Create the Linear OAuth2 App (`Difflab Dev` or `Difflab`)

Open **https://linear.app/cloudvoyant/settings/api/applications/new** and configure:

| Field | Dev (`Difflab Dev`) | Prod (`Difflab`) |
| --- | --- | --- |
| **Application name** | `Difflab Dev` | `Difflab` |
| **Developer name / URL** | `Difflab` / `https://difflab.io` | `Difflab` / `https://difflab.io` |
| **Callback URL** | `<BASE_URL>/api/integrations/linear/callback` | `https://app.difflab.io/api/integrations/linear/callback` |
| **Webhooks** | Enabled -> `<BASE_URL>/api/webhooks/linear` | Enabled -> `https://app.difflab.io/api/webhooks/linear` |
| **Webhook events** | `Issues`, `Comments`, `Issue labels` | `Issues`, `Comments`, `Issue labels` |

**Bot actor authorization (`actor=app`):**

Include `actor=app` in the Linear OAuth authorize URL so Linear creates the dedicated `Difflab` app actor:

```text
https://linear.app/oauth/authorize?client_id=<LINEAR_CLIENT_ID>&redirect_uri=<CALLBACK_URL>&response_type=code&actor=app&scope=read,write,issues:create,comments:create
```

**Store the credentials in GCP Secret Manager / deployment env:**

```bash
LINEAR_CLIENT_ID="<client-id>"
LINEAR_CLIENT_SECRET="<client-secret>"
LINEAR_WEBHOOK_SECRET="<signing-secret-from-linear-app-page>"
```

## 3. Store secrets in GCP Secret Manager (`difflab-io`)

For hosted `difflab-io` dev testing, store each secret in GCP Secret Manager (never commit plaintext keys or put them in `mise.toml`):

```bash
# Example for one secret (repeat for each key above)
printf '%s' "$GITHUB_WEBHOOK_SECRET" | gcloud secrets versions add difflab-dev-github-webhook-secret \
  --project=cloudvoyant-openbase --data-file=-
```

## 4. Generic Standard Webhooks, Bot-Echo Suppression, Outbox Retries & Replay (ADR 0010)

In addition to GitHub (`/api/webhooks/github/:id`, verified via `@octokit/webhooks-methods`) and Linear (`/api/webhooks/linear/:id`, verified via `@linear/sdk/webhooks`), Difflab accepts generic Standard Webhooks deliveries on `POST /api/webhooks/standard/:id` verified on raw request bytes via `standardwebhooks` (`MIT`).

- **Bot-echo loop suppression:** Inbound deliveries authored by `Bot` accounts, handles matching org `bot_principals`, payloads containing `X-Difflab-Bot-Origin` / `<!-- difflab-bot-origin -->`, active overlapping runs, or events inside a rule's `cooldown_seconds` window are recorded as `ignored` with an explicit `suppressed_reason` (`bot_actor`, `origin_marker`, `active_run`, or `cooldown`).
- **Postgres transactional outbox:** When `difflab-sandbox-api` is briefly unreachable, verified deliveries are stored as `retry_pending` (returning `202 Accepted` immediately) and retried every 15 seconds under a Postgres advisory lock with the original `delivery_key` as `idempotency_key` (max 5 attempts, zero cloud queues).
- **Redaction, retention & replay:** Only secret-stripped `payload_summary_json` metadata is persisted; an advisory-locked daily cleanup deletes rows older than `DIFFLAB_WEBHOOK_RETENTION_DAYS` (default `30`). Org admins can manually replay failed, ignored, or retry-pending deliveries via `POST /api/webhooks/deliveries/:id/replay` (or the **Replay** button in `/<org>/webhooks`) with a fresh idempotency key (`<delivery_key>:replay:<epochMs>`).

## 5. Verify end-to-end against `difflab-io/difflab-e2e`

1. Install `difflab-dev` on `difflab-io/difflab-e2e` and link `Difflab Dev` to your Linear workspace.
2. Open `/<org>/sandboxes` in Difflab Web to confirm `mise.toml` and `fnox.toml`, and ensure `difflab-dev-openrouter` is populated in GCP Secret Manager so sandbox VMs receive `OPENROUTER_API_KEY`.
3. Run a remote flow targeting `difflab-io/difflab-e2e` (`difflab flow go <flow> --remote --org <org> --workspace DIFFLAB`) and verify the pushed branch/commit appears under `difflab-dev[bot]` on GitHub.

## References

- [ADR 0004: Sandboxes: Workstations, Infra-Agnostic Execution, Lifecycle, LLM Providers, and Secrets](../adr/0004-sandboxes/ADR.md)
- [ADR 0005: Remote Flows: Dispatch, Inbound Webhooks, Store Sync, Live Progress, and Attach](../adr/0005-remote-flows/ADR.md)
