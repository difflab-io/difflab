# Remote Store Sync, Object Storage, and Read-Only UI

This document describes how Difflab synchronizes local `.difflab/` artifacts to remote object storage and serves read-only workspace views across `local`, self-hosted, and SaaS (`difflab.io`) modes. See [ADR 0003](../../../adr/0003-namespaces-object-storage-and-sync/ADR.md) for the decision record.

## Object storage layout

Remote object keys use immutable UUIDs (never mutable handles or slugs) so handle renames never relocate objects:

```text
bucket/
├── users/<userUuid>/
│   └── workspaces/<workspaceKey>/
│       └── repos/<repoSlug>/
│           └── {plans,flows,reviews,explore,blames,rootcauses}/<slug>/<file>
└── orgs/<orgUuid>/
    └── workspaces/<workspaceKey>/
        └── repos/<repoSlug>/
            └── users/<userUuid>/
                └── {plans,flows,reviews,explore,blames,rootcauses}/<slug>/<file>
```

- Personal accounts (`organizations.kind = 'personal'`) store files under `users/<userUuid>/`.
- Team organizations (`organizations.kind = 'org'`) isolate each member under `orgs/<orgUuid>/.../users/<userUuid>/`.
- `difflab-storage/keys` (`libs/difflab-storage/src/keys.ts`) validates every segment and asserts UUID syntax via `remoteStore.buildKey(...)` (`buildArtifactObjectKey`).

## Brokered two-way sync

`apps/difflab-cli` runs non-destructive global two-way `difflab sync` across `~/.difflab/workspaces/<WORKSPACE>/<repoSlug>` (`--workspace <key>`, `--repo <slug>`, `--dry-run`, `--prefer local|remote`, `--org <handle>`, `--json`), auto-creating missing remote workspaces and linking repositories while treating remote as the durable archive scoped strictly to the authenticated user's own `users/<userUuid>/` subtree (missing local files never delete remote artifacts, other team members' artifacts are never pulled, and concurrent conflicts preserve both sides per target). In `local` mode, `difflab sync` prints a local-only notice and exits `0` without network calls.

In `cloud` mode:

1. The CLI hashes `.difflab/{plans,flows,reviews,explore,blames,rootcauses}/` files (SHA-256), skips escaping symlinks, and rejects files larger than 10 MiB.
2. The CLI calls `POST /api/workspaces/:key/sync/plan` with local hashes and its last synced `.sync-manifest.json`.
3. `difflab-web` compares hashes against the PostgreSQL `artifacts` table scoped to the caller's `userUuid` and returns 5-minute presigned S3 or GCS PUT and GET URLs.
4. The CLI transfers files directly with S3 or GCS (writing downloads atomically) and calls `POST /api/workspaces/:key/sync/commit`.
5. `difflab-web` runs `headObject` on each uploaded key (returning `409` if missing) before upserting `artifacts` rows.

## Read-only UI and query mechanics

`apps/difflab-web` serves read-only views (`Home`, `Plans`, `Reviews`, `Flows`, and `/user/profile` with live Sync Status) at both org-level (`/<owner>/*`) and workspace-level (`/<owner>/<workspace>/*`, with optional `?repoFilter=<slug>` repo scoping) using `@cloudvoyant/helical-svelte` and `@difflab/ui`. Reserved platform, taxonomy, VCS, and wiki handles are rejected at the router level by `apps/difflab-web/src/params/owner.ts`.

- Sidebar lists read from the PostgreSQL `artifacts` table (or `$DIFFLAB_HOME/workspaces/` with legacy `$DIFFLAB_HOME/projects/` fallback in `local` mode) with zero S3 or GCS calls.
- `Plans`, `Reviews`, and `Flows` default the cloud author filter to `Mine` (with an `All` toggle).
- Opening a specific artifact triggers one targeted `GET` per file from S3 or GCS and renders sanitized Markdown blocks via Helical UI `Prose`, `Mermaid`, and `CodeBlock`, with an LGTM-style right widget sidebar for the artifact's `Files` explorer and `Logs`.
