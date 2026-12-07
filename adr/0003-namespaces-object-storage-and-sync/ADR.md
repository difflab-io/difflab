# Unified personal and org namespaces, UUID-scoped object storage, and per-user two-way sync

- **Status:** proposed
- **Deciders:** Difflab maintainers
- **Date:** 2026-12-05

## Context and Problem Statement

Difflab needs to sync local `.difflab/` artifacts (plans, flow runs, reviews, and explorations) to S3-compatible storage (self-hosted) and Google Cloud Storage (GCS, SaaS) while keeping `local` mode offline. Personal accounts (`difflab.io/sid`) and team organizations (`difflab.io/cloudvoyant`) share one global handle namespace and own public or private workspaces (`/<owner>/<workspace>`).

We must decide the bucket key layout, how org workspaces isolate users during two-way `difflab sync` and remote agent delegation, and how the Web UI queries artifacts across users without slow bucket scans.

## Decision Drivers

- Keep `local` mode offline with zero cloud credentials or storage setup.
- Use immutable UUIDs (never mutable handles) in bucket keys so handle renames never move objects.
- Keep org data under `orgs/<orgUuid>/` so `difflab-io` can enforce per-org bucket or IAM policies.
- Make bare two-way `difflab sync` safe against same-day slug collisions, noisy teammate pulls, and remote-agent overwrite risk.
- Query workspace artifacts by author (`Mine` default on `Plans` and `Flows`, `All` default on `Reviews`), status (`Active` vs `Completed`), and title without N+1 S3/GCS `HEAD` calls.
- Prevent accidental or unauthorized `org -> personal` workspace exfiltration.

## Considered Options

### Option A: Org-first UUID prefixes with per-user subdirectories + PostgreSQL `artifacts` index

```text
bucket/
├── users/<userUuid>/                                  personal account workspaces
│   └── workspaces/<workspaceKey>/
│       └── repos/<repoSlug>/
│           └── {plans,flows,reviews,explore}/<slug>/<file>
└── orgs/<orgUuid>/                                    team organization workspaces
    └── workspaces/<workspaceKey>/
        └── repos/<repoSlug>/
            └── users/<userUuid>/                      per-user isolation inside org
                └── {plans,flows,reviews,explore}/<slug>/<file>
```

#### Pros

- Handle renames update only PostgreSQL and never move bucket objects.
- All org artifacts stay under `orgs/<orgUuid>/` for IAM isolation, retention, and offboarding.
- Two-way `difflab sync` and remote agents stay scoped to one `users/<userUuid>/` subtree with zero cross-user slug collisions.
- One SQL query on `artifacts` powers workspace-wide `All` and `Mine` UI views without S3/GCS `ListObjects` + `HEAD` loops.
- Developer machines never hold bucket credentials because `difflab-web` issues short-lived presigned URLs.

#### Cons

- Two teammates cannot co-edit one `PLAN.md` key in place without a handoff or future annotation layer.
- Workspace transfer (`personal -> org` or `org -> org`) must copy objects to the target UUID prefix and delete the old prefix.

### Option B: Shared flat org workspace path + PostgreSQL `artifacts` index

```text
bucket/
├── users/<userUuid>/
│   └── workspaces/<workspaceKey>/repos/<repoSlug>/{plans,flows,reviews,explore}/<slug>/<file>
└── orgs/<orgUuid>/
    └── workspaces/<workspaceKey>/repos/<repoSlug>/{plans,flows,reviews,explore}/<slug>/<file>
```

#### Pros

- Teammates can co-edit or hand off one `PLAN.md` path in place.
- Selective pulling by `created_by_user_id` still works through PostgreSQL.

#### Cons

- Two teammates creating the same `YYMMDD-<slug>` on the same day collide on the same bucket key.
- A remote agent delegated for one user can overwrite another teammate's files unless extra per-slug locks are enforced.

### Option C: Cross-workspace user-global store (or bucket-only without PostgreSQL index)

```text
bucket/
└── users/<userUuid>/
    └── {plans,flows,reviews,explore}/<slug>/<file>    org & workspace tracked only in DB
```

#### Pros

- Moving workspaces never copies bucket objects.
- Eliminating the PostgreSQL `artifacts` table avoids one table migration.

#### Cons

- Mixes org-owned data into user prefixes, breaking per-org IAM policies, offboarding, and compliance deletion in `difflab-io`.
- Without a PostgreSQL `artifacts` table, S3/GCS `ListObjects` returns only `{ key, lastModified, size, etag }` (no custom metadata, title, or status), forcing slow N+1 `HEAD`/`GET` calls or race-prone `index.json` manifests.

## Decision Outcome

Chosen option: Option A, because it preserves strict `orgs/<orgUuid>/` boundaries, prevents cross-user collisions during bare two-way `difflab sync` and remote delegation, and keeps workspace-wide UI queries instant via PostgreSQL.

### Data model and query path

```mermaid
erDiagram
  organizations ||--o{ workspaces : owns
  organizations ||--o{ artifacts : scopes_rls
  workspaces ||--o{ artifacts : contains
  users ||--o{ artifacts : created_by

  organizations {
    uuid id PK
    text slug UK "global handle (difflab.io/slug)"
    text kind "personal or org"
    uuid owner_user_id FK "set when personal"
  }
  workspaces {
    uuid id PK
    uuid organization_id FK
    text key
    text visibility "private or public"
  }
  artifacts {
    uuid id PK
    uuid organization_id FK
    uuid workspace_id FK
    text workspace_key
    text repo_slug
    uuid created_by_user_id FK
    text kind "plan, flow, review, or explore"
    text slug
    text title
    text status
    jsonb manifest_json "relativePath + sha256"
  }
```

### Query mechanics

```mermaid
flowchart TD
  Req["1. Browser opens /cloudvoyant/DIFFLAB/plans (or /reviews)"]
  Req --> Auth["2. difflab-web checks org membership (or public visibility) and sets Postgres RLS"]
  Auth --> Filter{"3. Author filter?"}
  Filter -->|"Plans and Flows default: Mine"| QueryMine["4a. SELECT artifacts WHERE workspace_key = DIFFLAB AND kind = plan AND created_by_user_id = me"]
  Filter -->|"Reviews default (or All toggle)"| QueryAll["4b. SELECT artifacts WHERE workspace_key = DIFFLAB AND kind = review"]
  QueryMine --> Sidebar["5. Render sidebar (Active and Completed titles) from Postgres only with zero S3 or GCS calls"]
  QueryAll --> Sidebar
  Sidebar --> Click["6. User opens one artifact row"]
  Click --> BuildKey["7. Build exact bucket key: orgs/orgUuid/workspaces/key/repos/repoSlug/users/createdByUserId/kind/slug/PLAN.md"]
  BuildKey --> FetchObj["8. Single GET from S3 or GCS, sanitize Markdown, and render read-only view"]
```

Sidebar lists read only from the PostgreSQL `artifacts` table so `Active` and `Completed` grouping, titles, and author filters (`Mine` default on `Plans` and `Flows`, `All` default on `Reviews`) run with zero S3 or GCS calls. Only opening a specific artifact triggers one targeted `GET` from object storage using the UUID path built from that row.

### Sync mechanics

```mermaid
flowchart TD
  SyncStart["1. Developer runs: difflab sync"]
  SyncStart --> ScanLocal["2. Hash local .difflab files with SHA-256"]
  ScanLocal --> SyncPlan["3. POST /api/workspaces/key/sync/plan (scoped to caller userUuid)"]
  SyncPlan --> Diff["4. Server diffs local hashes vs artifacts.manifest_json for caller userUuid"]
  Diff --> Presign["5. Server returns 5-min presigned PUT and GET URLs locked to caller UUID prefix"]
  Presign --> MoveFiles["6. CLI PUTs uploads and GETs downloads directly with S3 or GCS (atomic local rename)"]
  MoveFiles --> Commit["7. POST /api/workspaces/key/sync/commit: server HEAD-checks objects and upserts artifacts rows"]
```

`difflab sync` runs two-way sync strictly inside the caller's `users/<userUuid>/` subtree so teammates never overwrite each other or pollute local `.difflab/` directories. Two-sided edits against the last synced SHA-256 manifest stop without overwriting unless `--prefer local` or `--prefer remote` is passed.

### Future collaborative editing under Option A

```mermaid
flowchart TD
  Alice["1. Alice creates plan a_123 at orgs/o_cvo/.../users/u_alice/plans/261205-auth/PLAN.md (sha256: v1)"]
  Alice --> Mode{"2. How does Bob collaborate?"}
  Mode -->|"Comments or review threads"| Thread["3a. POST /api/artifacts/a_123/threads saved in Postgres threads table (PLAN.md untouched)"]
  Mode -->|"Direct edit (Web UI or opt-in CLI)"| Edit["3b. Bob loads a_123 with baseHash = v1, edits, and submits If-Match: v1"]
  Edit --> Check{"4. Org member and currentHash matches v1?"}
  Check -->|"hash mismatch"| Conflict["Return 409 Conflict and Bob refreshes before saving"]
  Check -->|"matches"| Save["5. Server writes to same key (users/u_alice) and updates Postgres: sha256 = v2, updated_by_user_id = u_bob"]
  Save --> AliceSync["6. Alice runs difflab sync: server sees v2 != v1 and pulls Bob's edit to Alice's laptop"]
```

In Option A, `created_by_user_id` fixes the immutable object key (`.../users/<created_by_user_id>/...`), while `artifacts.id` is the stable handle for collaboration. Review threads attach to `artifacts.id` in PostgreSQL without touching S3 or GCS. Direct co-editing writes to that same object key under optimistic locking (`If-Match` on `sha256`), updating `updated_by_user_id` so the creator's next `difflab sync` pulls the teammate's change automatically; for CLI co-editing, a teammate opts in to one `artifact.id` rather than syncing all teammates' drafts.

### Companion account and security rules

- Global handles (`difflab.io/<handle>`) share `organizations.slug` across `personal` and `org` accounts, guarded by `RESERVED_HANDLES` (platform, taxonomy, VCS/Git, and wiki/docs keywords) in both Zod schemas and SvelteKit's `[owner=owner]` route matcher.
- Both personal accounts and team organizations support unlimited workspaces with `private` (default) or `public` visibility. Personal collaboration limits are deferred.
- Workspace transfer (`POST /api/workspaces/:key/transfer`) is API and Web UI only (no standalone CLI transfer command), requires the `owner` role in the source account, allows only `personal -> org` and `org -> org`, and blocks `org -> personal` with `403`.

### Positive Consequences

- Renaming a user or org handle never moves S3 or GCS objects.
- Bare two-way `difflab sync` (`--dry-run`, `--prefer local|remote`) is safe against cross-user collisions and bounds remote agent blast radius to one `users/<userUuid>/` subtree.
- Workspace-wide UI filtering (`Mine` vs `All`, `Active` vs `Completed`) runs in one SQL query without bucket scans.

### Negative Consequences

- Workspace transfer must copy objects across UUID prefixes before committing and deleting the old prefix.
- Direct multi-user co-editing of one `PLAN.md` file is not supported in v1.
- Automated E2E tests require an in-process S3 emulator (`e2e/common/s3-emulator.ts`) alongside `PGlite`.

## References

- [ADR 0001: Self-contained `difflab-web` vs. composable containers](../0001-self-contained-web-vs-composable-containers/ADR.md)
- [ADR 0002: Organization, Team, and Workspace taxonomy](../0002-org-team-workspace-taxonomy/ADR.md)
- Core concepts PRD: `prd/0001-core-concepts/README.md`
- Implementation plan: `.difflab/plans/261205-store-sync-and-readonly-ui/PLAN.md`
