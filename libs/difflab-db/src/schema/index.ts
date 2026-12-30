import type { ArtifactRow } from './artifact.js'
import type { BotPrincipal, UserExternalIdentity } from './attribution.js'
import type { AgentCatalogRow, HarnessCatalogRow, ModelPricingCatalogRow } from './catalog.js'
import type { ExecutionJob, ExecutionRunner, ExecutionSandbox } from './execution.js'
import type { GitRemote } from './git-remote.js'
import type { LocalProfile } from './local-profile.js'
import type { FlowRun, FlowRunModelUsage, MetricsRollup } from './metrics.js'
import type { Organization, OrganizationMember } from './organization.js'
import type { Sandbox, SandboxSession, WorkstationConfig } from './sandbox.js'
import type { FlowDispatchJob, SandboxPolicy, SandboxRunner } from './sandbox-runner.js'
import type { Team, TeamMember } from './team.js'
import type { User, UserOidcIdentity } from './user.js'
import type { WebhookDelivery, WebhookIntegration, WebhookTriggerRule } from './webhook.js'
import type { Workspace } from './workspace.js'

// Types -----------------------------------------------------------------------
/** Kysely table map for shared tables present on both SQLite and PostgreSQL. */
export type CoreDatabase = {
  workspaces: Workspace
  git_remotes: GitRemote
  local_profile: LocalProfile
  flow_runs: FlowRun
  flow_run_model_usage: FlowRunModelUsage
  agent_catalog: AgentCatalogRow
  harness_catalog: HarnessCatalogRow
  model_pricing_catalog: ModelPricingCatalogRow
  sandbox_runners: SandboxRunner
  flow_dispatch_jobs: FlowDispatchJob
  sandbox_policies: SandboxPolicy
  webhook_integrations: WebhookIntegration
  webhook_trigger_rules: WebhookTriggerRule
  webhook_deliveries: WebhookDelivery
}

/** Kysely table map for cloud-only tenancy tables present on PostgreSQL. */
export type CloudDatabase = {
  organizations: Organization
  organization_members: OrganizationMember
  teams: Team
  team_members: TeamMember
  users: User
  user_oidc_identities: UserOidcIdentity
  artifacts: ArtifactRow
  workstation_configs: WorkstationConfig
  sandboxes: Sandbox
  sandbox_sessions: SandboxSession
  bot_principals: BotPrincipal
  user_external_identities: UserExternalIdentity
  metrics_rollups: MetricsRollup
  execution_runners: ExecutionRunner
  execution_sandboxes: ExecutionSandbox
  execution_jobs: ExecutionJob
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
export {
  AttributionModel,
  attributionContributorSchema,
  attributionOverrideAuditSchema,
  attributionPayloadSchema,
  BotPrincipalModel,
  botPrincipalKindSchema,
  botPrincipalSchema,
  botPrincipalStatusSchema,
  executorTypeSchema,
  externalIdentityProviderSchema,
  humanContributionSchema,
  ownerTypeSchema,
  UserExternalIdentityModel,
  userExternalIdentitySchema,
  type AttributionContributor,
  type AttributionOverrideAudit,
  type AttributionOverrideInput,
  type AttributionPayload,
  type BotPrincipal,
  type BotPrincipalKind,
  type BotPrincipalStatus,
  type ExecutorType,
  type ExternalIdentityProvider,
  type HumanContribution,
  type OwnerType,
  type UserExternalIdentity,
} from './attribution.js'
export {
  AgentCatalogModel,
  agentCatalogEntrySchema,
  agentCatalogRowSchema,
  DEFAULT_AGENT_CATALOG_SEEDS,
  DEFAULT_HARNESS_CATALOG_SEEDS,
  DEFAULT_MODEL_PRICING_SEEDS,
  HarnessCatalogModel,
  harnessCatalogEntrySchema,
  harnessCatalogRowSchema,
  ModelPricingCatalogModel,
  modelPricingCatalogEntrySchema,
  modelPricingCatalogRowSchema,
  type AgentCatalogEntry,
  type AgentCatalogRow,
  type HarnessCatalogEntry,
  type HarnessCatalogRow,
  type MetricsCatalogSnapshot,
  type ModelPricingCatalogEntry,
  type ModelPricingCatalogRow,
  type ModelPricingRate,
} from './catalog.js'
export {
  DEFAULT_CUSTOM_FLOW_MINUTES,
  DEFAULT_FLOW_BASELINE_MINUTES,
  DEFAULT_HOURLY_RATE_USD,
  FlowRunModel,
  FlowRunModelUsageModel,
  flowRunModelUsageInputSchema,
  flowRunModelUsageSchema,
  flowRunSchema,
  flowRunStatusSchema,
  metricsCountersSchema,
  metricsGranularitySchema,
  MetricsRollupModel,
  metricsRollupSchema,
  rollupExecutorFilterSchema,
  storedRollupGranularitySchema,
  type BugMetricEvent,
  type DefectBucketDelta,
  type DerivedLaborSaved,
  type FlowRun,
  type FlowRunInput,
  type FlowRunModelUsage,
  type FlowRunModelUsageInput,
  type FlowRunStatus,
  type FlowSummaryPoint,
  type LaborSavedFormulaConfig,
  type MergedPrMetricEvent,
  type MetricsBucketPoint,
  type MetricsCounters,
  type MetricsGranularity,
  type MetricsQuery,
  type MetricsQueryResult,
  type MetricsRollup,
  type MetricsScope,
  type ModelUsageTotals,
  type ResolvedFlowOwnership,
  type RollupExecutorFilter,
  type RollupSlice,
  type ScopeBreakdownPoint,
  type StoredRollupGranularity,
} from './metrics.js'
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
export {
  UserModel,
  UserOidcIdentityModel,
  userOidcIdentitySchema,
  userSchema,
  type User,
  type UserOidcIdentity,
} from './user.js'
export {
  muxBackendSchema,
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
  type Sandbox,
  type SandboxProviderKind,
  type SandboxSession,
  type SandboxSessionStatus,
  type SandboxStatus,
  type WorkstationConfig,
} from './sandbox.js'
export {
  DEFAULT_LOCAL_JOB_LEASE_MS,
  DEFAULT_REMOTE_JOB_LEASE_MS,
  DEFAULT_RUNNER_PRESENCE_LEASE_MS,
  dispatchAssignedTargetSchema,
  dispatchExecutionTargetSchema,
  dispatchSourceKindSchema,
  FlowDispatchJobModel,
  flowDispatchJobSchema,
  flowDispatchJobStatusSchema,
  sandboxLocalInterruptionPolicySchema,
  SandboxPolicyModel,
  sandboxPolicySchema,
  sandboxRunnerEnvironmentSchema,
  SandboxRunnerModel,
  sandboxRunnerSchema,
  sandboxRunnerStatusSchema,
  type DispatchAssignedTarget,
  type DispatchExecutionTarget,
  type DispatchSourceKind,
  type FlowDispatchJob,
  type FlowDispatchJobStatus,
  type SandboxLocalInterruptionPolicy,
  type SandboxPolicy,
  type SandboxRunner,
  type SandboxRunnerEnvironment,
  type SandboxRunnerStatus,
} from './sandbox-runner.js'
export {
  WebhookDeliveryModel,
  webhookDeliverySchema,
  webhookDeliveryStatusSchema,
  WebhookIntegrationModel,
  webhookIntegrationModeSchema,
  webhookIntegrationSchema,
  webhookIntegrationStatusSchema,
  webhookProviderSchema,
  webhookSuppressedReasonSchema,
  WebhookTriggerRuleModel,
  webhookTriggerRuleSchema,
  type WebhookDelivery,
  type WebhookDeliveryStatus,
  type WebhookIntegration,
  type WebhookIntegrationMode,
  type WebhookIntegrationStatus,
  type WebhookProvider,
  type WebhookSuppressedReason,
  type WebhookTriggerRule,
} from './webhook.js'
export {
  callbackStatusSchema,
  executionEnvironmentSchema,
  executionJobKindSchema,
  ExecutionJobModel,
  executionJobSchema,
  executionJobStatusSchema,
  executionMuxBackendSchema,
  ExecutionRunnerModel,
  executionRunnerSchema,
  executionRunnerStatusSchema,
  ExecutionSandboxModel,
  executionSandboxSchema,
  executionSandboxStatusSchema,
  executionTargetEnvironmentSchema,
  sandboxRuntimeKindSchema,
  type CallbackStatus,
  type ExecutionEnvironment,
  type ExecutionJob,
  type ExecutionJobKind,
  type ExecutionJobStatus,
  type ExecutionMuxBackend,
  type ExecutionRunner,
  type ExecutionRunnerStatus,
  type ExecutionSandbox,
  type ExecutionSandboxStatus,
  type ExecutionTargetEnvironment,
  type SandboxRuntimeKind,
} from './execution.js'
export {
  WorkspaceModel,
  workspaceSchema,
  workspaceVisibilitySchema,
  type Workspace,
  type WorkspaceVisibility,
  type WorkspaceWithRemotes,
} from './workspace.js'
