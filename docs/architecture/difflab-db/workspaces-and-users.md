# Difflab DB Organizations, Teams, and Users: software architecture

## Overview

The `organizations`, `teams`, and `users` query modules, Zod entity schemas (`OrganizationModel`, `OrganizationMemberModel`, `TeamModel`, `TeamMemberModel`, and `UserModel`), and cloud migrations (`0002_cloud_tenancy`, `0003_orgs_and_teams`, `0005_org_rls`) provide top-level tenant identity, SSO-ready organization boundaries, org-level default and custom teams, user directory records, and PostgreSQL row-level security (RLS) for cloud deployments. These tables exist only on PostgreSQL and are never created on local SQLite.

## Requirement

### Functional

- Every signed-up user creates or joins an organization with a globally unique lowercase handle/slug (`2..48` characters) and display name.
- Creating an organization atomically creates an org-level default team (`is_default = true`) and adds the founding user as organization `owner` and default team member.
- Organizations can create additional teams (`slug` unique per organization) and manage team memberships (`lead | member`) to drive future work assignments and group visibility.
- Updating an existing organization or team member's role keeps their original join timestamp unchanged.
- Cloud services upsert users by normalized lowercase email address (or OIDC `sub`), updating their display name on repeat sign-in while preserving stable identity and creation timestamp.

### Non-Functional

- Database-enforced tenant isolation restricts non-superuser queries on workspaces, Git remotes, organization memberships, teams, and team memberships to the active organization.
- Concurrent user sign-ins, organization handle claims, and team creation calls never create duplicate emails, duplicate org handles, duplicate default teams, or duplicate team slugs within an organization.

## Design

### Components and Responsibilities

```mermaid
flowchart LR
  Cloud["Cloud Auth / Onboarding"] --> OS["createOrganizationQueries<br/>(src/queries/organizations.ts)"]
  Cloud --> TS["createTeamQueries<br/>(src/queries/teams.ts)"]
  Cloud --> US["createUserQueries<br/>(src/queries/users.ts)"]
  OS --> Entities["OrganizationModel, TeamModel, UserModel<br/>(src/schema/{organization,team,user}.ts)"]
  TS --> Entities
  US --> Entities
  OS --> OrgTables[("organizations & organization_members")]
  TS --> TeamTables[("teams & team_members")]
  US --> UserTable[("users")]
  RLS["migrations/0005_org_rls.ts<br/>(PostgreSQL RLS Policies)"] -.->|"difflab.organization_id"| Scoped[("workspaces, git_remotes, organization_members, teams, team_members")]
```

- `migrations/0003_orgs_and_teams.ts` (`migrationType: 'cloud'`) renames the legacy `workspaces` tenant table to `organizations` and `workspace_members` to `organization_members`, creates `teams` and `team_members`, and backfills a default team for every existing organization.
- `migrations/0005_org_rls.ts` (`migrationType: 'cloud'`) binds PostgreSQL RLS policies across `workspaces`, `git_remotes`, `organization_members`, `teams`, and `team_members` to `current_setting('difflab.organization_id', true)`.
- `src/queries/organizations.ts` exposes `createOrganization` (transactional org + default team + optional founding owner membership), `getOrganizationById`, `getOrganizationBySlug`, `listOrganizationsForUser`, `upsertMember`, and `listMembers`.
- `src/queries/teams.ts` exposes `createTeam`, `listTeams`, `getTeamBySlug`, `getDefaultTeam`, `upsertTeamMember`, and `listTeamMembers`.
- `src/queries/users.ts` exposes `createUser`, `upsertUserByEmail`, `getUserByEmail`, and `getUserById`.

### Data and Control Flow

1. On first OIDC sign-in, `upsertUserByEmail` creates or updates the `users` row keyed by normalized email and stable identity.
2. During onboarding, `createOrganization(slug, name, ownerUserId)` validates the handle, inserts the `organizations` row, inserts the `organization_members` row (`role: 'owner'`), creates the default `teams` row (`slug: 'default'`, `is_default: true`), and inserts the owner into `team_members` inside one transaction.
3. Adding a new member to an organization via `upsertMember` also ensures membership in the organization's default team.

### Interfaces and Contracts

```ts
export type OrganizationRole = 'owner' | 'admin' | 'member'
export type TeamRole = 'lead' | 'member'

export type Organization = {
  id: string
  slug: string
  name: string
  createdAt: string
}

export type Team = {
  id: string
  organizationId: string
  slug: string
  name: string
  isDefault: boolean
  createdAt: string
}

export type TeamMember = {
  teamId: string
  userId: string
  organizationId: string
  role: TeamRole
  createdAt: string
}

export type User = {
  id: string
  email: string
  displayName: string
  createdAt: string
}

export type OrganizationMember = {
  organizationId: string
  userId: string
  role: OrganizationRole
  createdAt: string
}
```

| Constraint / Policy | Target | Rule |
| --- | --- | --- |
| `organizations.slug` unique | `organizations` | Globally unique lowercase handle (`^[a-z0-9][a-z0-9-]{1,47}$`). |
| `teams_org_slug_unique` | `teams` | Unique `(organization_id, slug)`. |
| `teams_org_default_unique` | `teams` | Partial unique index on `(organization_id) WHERE is_default = true`. |
| `users.email` unique | `users` | Normalized lowercase email address. |
| `organization_members_pk` | `organization_members` | Primary key `(organization_id, user_id)` with cascading FKs. |
| `team_members_pk` | `team_members` | Primary key `(team_id, user_id)` with cascading FKs. |
| `org_isolation_*` RLS | `workspaces`, `git_remotes`, `organization_members`, `teams`, `team_members` | `USING` and `WITH CHECK` require `organization_id = current_setting('difflab.organization_id', true)`. |

## Implementation

### Defense-in-Depth Tenant Isolation

Query modules always filter explicitly by `.where('organization_id', '=', organizationId)` on both SQLite and PostgreSQL, while PostgreSQL RLS policies in `migrations/0005_org_rls.ts` add database-enforced tenant isolation whenever sessions bind `SET LOCAL difflab.organization_id`.

## References

- Dual-dialect database overview and ERD: [index.md](./index.md)
- Cloud tenancy migrations: `libs/difflab-db/migrations/0002_cloud_tenancy.ts`, `0003_orgs_and_teams.ts`, `0005_org_rls.ts`

## Unified Handles, Visibility, and Transfers

Personal accounts (`kind = 'personal'`) and team organizations (`kind = 'org'`) share `organizations.slug` with no workspace count limit. Workspaces support `private` (default) or `public` visibility. Transfers are API-only (`POST /api/workspaces/:key/transfer`), require the `owner` role in the source account, and forbid `org -> personal` transfers (`403`).
