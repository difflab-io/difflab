# Difflab DB Workspaces and Git Remotes: software architecture

## Overview

The `workspaces` and `git-remotes` query modules and Zod entity schemas in `libs/difflab-db` store organization-scoped workspace definitions (formerly `projects`) and canonical Git remote links across SQLite and PostgreSQL. Every operation runs in the context of an `ActorContext` (`organizationId` and optional `userId`).

## Requirement

### Functional

- Callers create workspaces with normalized uppercase keys (`3..16` alphanumeric characters starting with a letter), trimmed names (`1..100` characters), and optional initial Git remote URLs.
- Callers list workspaces in ascending key order or fetch a single workspace by key together with its ordered Git remote links.
- Linking a Git remote URL already attached to the same workspace returns the existing remote record idempotently.
- Duplicate workspace keys, duplicate initial remote URLs, or remote URLs already linked to a different workspace in the same organization are rejected as conflicts, while identical keys and URLs across different organizations succeed independently.

### Non-Functional

- Workspace creation and initial Git remote links succeed or roll back atomically so failed calls leave zero partial state.
- Concurrent requests within an organization cannot create duplicate workspace keys, duplicate remote URL links, or colliding remote slugs.

## Design

### Components and Responsibilities

```mermaid
flowchart LR
  API["WorkspaceService / Legacy Seeder"] -->|"ActorContext"| Workspaces["createWorkspaceQueries<br/>(src/queries/workspaces.ts)"]
  API -->|"ActorContext"| Remotes["createGitRemoteQueries<br/>(src/queries/git-remotes.ts)"]
  Workspaces --> Entities["WorkspaceModel & GitRemoteModel<br/>(src/schema/{workspace,git-remote}.ts)"]
  Remotes --> Entities
  Workspaces -->|"canonicalGitUrl / repositorySlug"| GitX["libs/utils/gitx"]
  Remotes -->|"canonicalGitUrl / repositorySlug"| GitX
  Workspaces --> Tables[("workspaces & git_remotes")]
  Remotes --> Tables
```

- `src/schema/workspace.ts` and `src/schema/git-remote.ts` define Zod schemas, row types, and validators on `WorkspaceModel` and `GitRemoteModel`.
- `src/queries/workspaces.ts` executes transactional `createWorkspace`, `listWorkspaces`, and `getWorkspaceById` queries.
- `src/queries/git-remotes.ts` executes idempotent `linkGitRemoteToWorkspace` upserts (`ON CONFLICT (organization_id, remote_url) DO NOTHING` followed by ownership verification).

### Data and Control Flow

When `linkGitRemoteToWorkspace(workspaceKey, origin, actor)` runs:

1. Normalize `organizationId`, uppercase `workspaceKey`, and canonicalize `origin` via `canonicalGitUrl`.
2. Look up `(organization_id, key)` inside a transaction; throw `WorkspaceNotFoundError` if absent.
3. Insert the candidate remote row with `ON CONFLICT (organization_id, remote_url) DO NOTHING`.
4. Select the row for `(organization_id, remote_url)`: if `workspace_id` matches the target workspace, return the row; otherwise throw `WorkspaceConflictError`.

### Interfaces and Contracts

```ts
export type GitRemote = {
  id: string
  organizationId: string
  workspaceId: string
  workspaceKey: string
  remoteUrl: string
  slug: string
  createdByUserId: string | null
  createdAt: string
}

export type Workspace = {
  id: string
  organizationId: string
  key: string
  name: string
  createdByUserId: string | null
  createdAt: string
}
```

| Index Name | Columns | Purpose |
| --- | --- | --- |
| `workspaces_org_key_unique` | `(organization_id, key)` | Enforces unique workspace keys per organization and accelerates `getWorkspaceById` and `listWorkspaces`. |
| `git_remotes_org_url_unique` | `(organization_id, remote_url)` | Prevents linking one canonical remote URL to two workspaces in the same organization and backs idempotent conflict handling. |
| `git_remotes_org_workspace_slug_unique` | `(organization_id, workspace_id, slug)` | Guarantees collision-free `.difflab/workspaces/<KEY>/<slug>` directory slugs within a workspace. |

## Implementation

### Cross-Dialect Timestamp and UUID Generation

`workspaces` and `git_remotes` generate UUID primary keys via `node:crypto` `randomUUID()` and ISO-8601 UTC timestamps in application code so SQLite and PostgreSQL share identical column types (`text`) without dialect-specific default expressions.

## References

- Dual-dialect database overview and ERD: [index.md](./index.md)
- Shared schema migrations: `libs/difflab-db/migrations/0001_initial.ts`, `libs/difflab-db/migrations/0004_projects_to_workspaces.ts`
