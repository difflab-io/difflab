import type { GitRemote } from './git-remote.js'
import type { Organization, OrganizationMember } from './organization.js'
import type { Team, TeamMember } from './team.js'
import type { User } from './user.js'
import type { Workspace } from './workspace.js'

// Types -----------------------------------------------------------------------
/** Kysely table map for shared tables present on both SQLite and PostgreSQL. */
export type CoreDatabase = {
  workspaces: Workspace
  git_remotes: GitRemote
}

/** Kysely table map for cloud-only tenancy tables present on PostgreSQL. */
export type CloudDatabase = {
  organizations: Organization
  organization_members: OrganizationMember
  teams: Team
  team_members: TeamMember
  users: User
}

/** Complete Kysely table map across shared and cloud-only tables. */
export type DifflabDatabase = CoreDatabase & CloudDatabase

// API -------------------------------------------------------------------------
export { defineModel, type Model } from 'utils/model'
export {
  DEFAULT_ACTOR,
  isoTimestampSchema,
  LOCAL_ORGANIZATION_ID,
  organizationIdSchema,
  organizationRoleSchema,
  teamRoleSchema,
  validateOrganizationId,
  validateWorkspaceKey,
  workspaceKeySchema,
  type ActorContext,
} from './common.js'
export { GitRemoteModel, gitRemoteSchema, type GitRemote } from './git-remote.js'
export {
  OrganizationMemberModel,
  OrganizationModel,
  organizationMemberSchema,
  organizationSchema,
  organizationSlugSchema,
  type Organization,
  type OrganizationMember,
  type OrganizationRole,
} from './organization.js'
export {
  TeamMemberModel,
  TeamModel,
  teamMemberSchema,
  teamSchema,
  teamSlugSchema,
  type Team,
  type TeamMember,
  type TeamRole,
} from './team.js'
export { UserModel, userSchema, type User } from './user.js'
export {
  WorkspaceModel,
  workspaceSchema,
  type Workspace,
  type WorkspaceWithRemotes,
} from './workspace.js'
