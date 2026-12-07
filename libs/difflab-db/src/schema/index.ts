import type { ArtifactRow } from './artifact.js'
import type { GitRemote } from './git-remote.js'
import type { LocalProfile } from './local-profile.js'
import type { Organization, OrganizationMember } from './organization.js'
import type { OrgVaultSecret, Sandbox, SandboxSession, WorkstationConfig } from './sandbox.js'
import type { Team, TeamMember } from './team.js'
import type { User } from './user.js'
import type { Workspace } from './workspace.js'

// Types -----------------------------------------------------------------------
/** Kysely table map for shared tables present on both SQLite and PostgreSQL. */
export type CoreDatabase = {
  workspaces: Workspace
  git_remotes: GitRemote
  local_profile: LocalProfile
}

/** Kysely table map for cloud-only tenancy tables present on PostgreSQL. */
export type CloudDatabase = {
  organizations: Organization
  organization_members: OrganizationMember
  teams: Team
  team_members: TeamMember
  users: User
  artifacts: ArtifactRow
  workstation_configs: WorkstationConfig
  sandboxes: Sandbox
  sandbox_sessions: SandboxSession
  org_vault_secrets: OrgVaultSecret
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
export {
  ArtifactModel,
  artifactFileEntrySchema,
  artifactKindSchema,
  artifactRowSchema,
  parseArtifactManifest,
  type ArtifactFileEntry,
  type ArtifactKind,
  type ArtifactRecord,
  type ArtifactRow,
} from './artifact.js'
export { GitRemoteModel, gitRemoteSchema, type GitRemote } from './git-remote.js'
export {
  DEFAULT_LOCAL_HANDLE,
  LocalProfileModel,
  localProfileSchema,
  localProfileSourceSchema,
  normalizeLocalHandle,
  type LocalProfile,
  type LocalProfileSource,
} from './local-profile.js'
export {
  isReservedHandle,
  OrganizationMemberModel,
  OrganizationModel,
  organizationKindSchema,
  organizationMemberSchema,
  organizationSchema,
  organizationSlugSchema,
  RESERVED_HANDLES,
  type Organization,
  type OrganizationKind,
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
  muxBackendSchema,
  OrgVaultSecretModel,
  orgVaultSecretSchema,
  SandboxModel,
  sandboxProviderKindSchema,
  sandboxSchema,
  SandboxSessionModel,
  sandboxSessionSchema,
  sandboxSessionStatusSchema,
  sandboxStatusSchema,
  WorkstationConfigModel,
  workstationConfigSchema,
  type MuxBackend,
  type OrgVaultSecret,
  type Sandbox,
  type SandboxProviderKind,
  type SandboxSession,
  type SandboxSessionStatus,
  type SandboxStatus,
  type WorkstationConfig,
} from './sandbox.js'
export {
  WorkspaceModel,
  workspaceSchema,
  workspaceVisibilitySchema,
  type Workspace,
  type WorkspaceVisibility,
  type WorkspaceWithRemotes,
} from './workspace.js'
