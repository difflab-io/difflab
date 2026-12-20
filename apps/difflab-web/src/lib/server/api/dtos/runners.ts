import {
  dispatchAssignedTargetSchema,
  dispatchExecutionTargetSchema,
  dispatchSourceKindSchema,
  executorTypeSchema,
  flowDispatchJobStatusSchema,
  muxBackendSchema,
  sandboxLocalInterruptionPolicySchema,
  sandboxRunnerEnvironmentSchema,
  sandboxRunnerStatusSchema,
  type FlowDispatchJob,
  type SandboxPolicy,
  type SandboxRunner,
} from 'difflab-db'
import { defineDTO } from 'utils/dto'
import { z } from 'zod'
import { workstationConfigDtoSchema } from './sandboxes.js'

// Constants -------------------------------------------------------------------
/** Serialized sandbox runner DTO schema. */
export const sandboxRunnerDtoSchema = z.strictObject({
  id: z.string().min(1),
  organizationId: z.string().min(1),
  userId: z.string().nullable(),
  sandboxId: z.string().nullable(),
  environment: sandboxRunnerEnvironmentSchema,
  runnerKey: z.string().min(1),
  displayName: z.string().min(1),
  muxBackend: muxBackendSchema,
  muxSession: z.string().min(1),
  defaultHarness: z.string().nullable(),
  maxConcurrency: z.number().int().min(1),
  activeJobs: z.number().int().min(0),
  workstationConfigSha256: z.string().nullable(),
  status: sandboxRunnerStatusSchema,
  lastHeartbeatAt: z.string(),
  leaseExpiresAt: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
})

/** Serialized flow dispatch job DTO schema. */
export const flowDispatchJobDtoSchema = z.strictObject({
  id: z.string().min(1),
  organizationId: z.string().min(1),
  workspaceId: z.string().nullable(),
  workspaceKey: z.string().min(1),
  targetUserId: z.string().min(1),
  requestedByUserId: z.string().min(1),
  flowRunId: z.string().min(1),
  parentFlowRunId: z.string().nullable(),
  executorType: executorTypeSchema,
  executorId: z.string().min(1),
  attributedUserId: z.string().nullable(),
  externalAuthorRef: z.string().nullable(),
  repoUrl: z.string().nullable(),
  repoSlug: z.string().nullable(),
  branchName: z.string().nullable(),
  flowName: z.string().min(1),
  prompt: z.string().nullable(),
  command: z.string().nullable(),
  sourceKind: dispatchSourceKindSchema,
  externalRef: z.string().nullable(),
  executionTarget: dispatchExecutionTargetSchema,
  assignedTarget: dispatchAssignedTargetSchema,
  targetSandboxId: z.string().nullable(),
  workstationConfigSha256: z.string().nullable(),
  runnerId: z.string().nullable(),
  sandboxSessionId: z.string().nullable(),
  muxBackend: muxBackendSchema.nullable(),
  muxSession: z.string().nullable(),
  muxWindow: z.string().nullable(),
  harnessKind: z.string().nullable(),
  conversationId: z.string().nullable(),
  status: flowDispatchJobStatusSchema,
  attemptCount: z.number().int().min(0),
  maxAttempts: z.number().int().min(1),
  errorMessage: z.string().nullable(),
  resultFlowPath: z.string().nullable(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  updatedAt: z.string(),
})

/** Serialized machine card schema nesting its currently running flows. */
export const activeMachineDtoSchema = z.strictObject({
  kind: z.enum(['workstation', 'sandbox']),
  id: z.string().min(1),
  displayName: z.string().min(1),
  ownerLabel: z.string().nullable(),
  status: z.string().min(1),
  runnerId: z.string().nullable(),
  sandboxId: z.string().nullable(),
  providerKind: z.string().nullable(),
  muxBackend: muxBackendSchema.nullable(),
  muxSession: z.string().nullable(),
  defaultHarness: z.string().nullable(),
  activeJobs: z.number().int().min(0),
  maxConcurrency: z.number().int().min(1),
  lastHeartbeatAt: z.string().nullable(),
  runningFlows: z.array(flowDispatchJobDtoSchema),
})

/** Serialized org sandbox policy DTO schema. */
export const sandboxPolicyDtoSchema = z.strictObject({
  organizationId: z.string().min(1),
  miseToml: z.string(),
  fnoxToml: z.string().nullable(),
  harnessConfigJson: z.string().nullable(),
  presenceLeaseMs: z.number().int().min(1_000),
  localJobLeaseMs: z.number().int().min(1_000),
  remoteJobLeaseMs: z.number().int().min(1_000),
  localInterruptionPolicy: sandboxLocalInterruptionPolicySchema,
  sha256: z.string().min(1),
  updatedByUserId: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
})

/** Response schema for `GET /api/sandboxes/overview`. */
export const sandboxesOverviewResponseSchema = z.strictObject({
  organizationId: z.string().min(1),
  organizationSlug: z.string().min(1),
  connectedWorkstations: z.array(activeMachineDtoSchema),
  activeSandboxes: z.array(activeMachineDtoSchema),
  unassignedJobs: z.array(flowDispatchJobDtoSchema),
  activeJobs: z.array(flowDispatchJobDtoSchema),
  policy: sandboxPolicyDtoSchema,
  workstation: workstationConfigDtoSchema.nullable(),
})

/** Request schema for `PUT /api/sandboxes/policy/:orgSlug`. */
export const updateSandboxPolicyRequestSchema = z.strictObject({
  miseToml: z.string(),
  fnoxToml: z.string().nullable().optional(),
  harnessConfigJson: z.string().nullable().optional(),
  presenceLeaseMs: z.number().int().min(1_000).optional(),
  localJobLeaseMs: z.number().int().min(1_000).optional(),
  remoteJobLeaseMs: z.number().int().min(1_000).optional(),
  localInterruptionPolicy: sandboxLocalInterruptionPolicySchema.optional(),
})

/** Response schema for `PUT /api/sandboxes/policy/:orgSlug`. */
export const sandboxPolicyResponseSchema = z.strictObject({
  policy: sandboxPolicyDtoSchema,
})

/** Request schema for `POST /api/sandboxes/dispatch`. */
export const dispatchFlowRequestSchema = z.strictObject({
  orgSlug: z.string().trim().min(1).optional(),
  workspaceKey: z.string().trim().min(1),
  flowName: z.string().trim().min(1),
  prompt: z.string().nullable().optional(),
  command: z.string().nullable().optional(),
  repoUrl: z.string().trim().min(1).nullable().optional(),
  repoSlug: z.string().trim().min(1).nullable().optional(),
  branchName: z.string().trim().min(1).nullable().optional(),
  targetUserId: z.string().trim().min(1).nullable().optional(),
  sourceKind: dispatchSourceKindSchema.optional(),
  externalRef: z.string().trim().min(1).nullable().optional(),
  parentFlowRunId: z.string().trim().min(1).nullable().optional(),
  executionTarget: dispatchExecutionTargetSchema.optional(),
  muxBackend: muxBackendSchema.nullable().optional(),
})

/** Response schema for `POST /api/sandboxes/dispatch`. */
export const dispatchFlowResponseSchema = z.strictObject({
  job: flowDispatchJobDtoSchema,
  routing: z.strictObject({
    target: dispatchAssignedTargetSchema,
    reason: z.enum([
      'local_online',
      'local_offline',
      'local_at_capacity',
      'forced_local',
      'forced_remote',
      'queued_waiting_for_local_runner',
    ]),
    runnerId: z.string().optional(),
    sandboxId: z.string().optional(),
    sandboxSessionId: z.string().optional(),
  }),
})

/** Response schema for `GET /api/sandboxes/dispatch/:jobId` and `POST /api/sandboxes/dispatch/:jobId/retry`. */
export const dispatchJobResponseSchema = z.strictObject({
  job: flowDispatchJobDtoSchema,
})

/** Request schema for `POST /api/sandboxes/dispatch/:jobId/retry`. */
export const retryDispatchJobRequestSchema = z.strictObject({
  assignedTarget: dispatchAssignedTargetSchema.optional(),
})

/** Response schema for `GET /api/sandboxes/runners`. */
export const listRunnersResponseSchema = z.strictObject({
  runners: z.array(sandboxRunnerDtoSchema),
})

/** Response schema for `DELETE /api/sandboxes/runners/:runnerId`. */
export const deleteRunnerResponseSchema = z.strictObject({
  deleted: z.literal(true),
  runnerId: z.string().min(1),
})

/** Request schema for `POST /api/sandboxes/runners/token`. */
export const mintRunnerTokenRequestSchema = z.strictObject({
  orgSlug: z.string().trim().min(1).optional(),
  sandboxId: z.string().trim().min(1),
  ttlSeconds: z
    .number()
    .int()
    .min(60)
    .max(60 * 60 * 24 * 30)
    .optional(),
})

/** Response schema for `POST /api/sandboxes/runners/token`. */
export const mintRunnerTokenResponseSchema = z.strictObject({
  token: z.string().min(1),
  expiresAt: z.string(),
  sandboxId: z.string().min(1),
})

/** Request schema for HTTP fallback `POST /api/sandboxes/runners/register`. */
export const registerRunnerRequestSchema = z.strictObject({
  orgSlug: z.string().trim().min(1).optional(),
  environment: sandboxRunnerEnvironmentSchema,
  runnerKey: z.string().trim().min(1),
  displayName: z.string().trim().min(1),
  sandboxId: z.string().trim().min(1).nullable().optional(),
  muxBackend: muxBackendSchema,
  muxSession: z.string().trim().min(1).optional(),
  defaultHarness: z.string().trim().min(1).nullable().optional(),
  maxConcurrency: z.number().int().min(1),
  workstationConfigSha256: z.string().trim().min(1).nullable().optional(),
})

/** Response schema for HTTP fallback `POST /api/sandboxes/runners/register`. */
export const registerRunnerResponseSchema = z.strictObject({
  runner: sandboxRunnerDtoSchema,
  heartbeatIntervalMs: z.number().int().positive(),
  presenceLeaseTtlMs: z.number().int().positive(),
  jobLeaseTtlMs: z.number().int().positive(),
  maxSocketLifetimeMs: z.number().int().positive(),
})

/** Request schema for HTTP fallback `POST /api/sandboxes/runners/:runnerId/heartbeat`. */
export const heartbeatRunnerRequestSchema = z.strictObject({
  activeJobs: z.number().int().min(0).optional(),
  status: sandboxRunnerStatusSchema.optional(),
  workstationConfigSha256: z.string().trim().min(1).nullable().optional(),
})

/** Response schema for HTTP fallback `POST /api/sandboxes/runners/:runnerId/heartbeat` and `/disconnect`. */
export const runnerStateResponseSchema = z.strictObject({
  runner: sandboxRunnerDtoSchema,
})

/** Response schema for HTTP fallback `POST /api/sandboxes/runners/:runnerId/claim`. */
export const claimNextJobResponseSchema = z.strictObject({
  job: flowDispatchJobDtoSchema.nullable(),
  leaseToken: z.string().nullable(),
  leaseExpiresAt: z.string().nullable(),
  syncToken: z.string().optional(),
  nextPollMs: z.number().int().positive(),
})

/** Request schema for HTTP fallback `POST /api/sandboxes/runners/jobs/:jobId/start`. */
export const startJobRequestSchema = z.strictObject({
  leaseToken: z.string().min(1),
  muxBackend: muxBackendSchema.nullable().optional(),
  muxSession: z.string().nullable().optional(),
  muxWindow: z.string().nullable().optional(),
  harnessKind: z.string().nullable().optional(),
  conversationId: z.string().nullable().optional(),
  sandboxSessionId: z.string().nullable().optional(),
})

/** Request schema for HTTP fallback `POST /api/sandboxes/runners/jobs/:jobId/heartbeat`. */
export const heartbeatJobRequestSchema = z.strictObject({
  leaseToken: z.string().min(1),
  conversationId: z.string().nullable().optional(),
  muxWindow: z.string().nullable().optional(),
})

/** Response schema for HTTP fallback `POST /api/sandboxes/runners/jobs/:jobId/heartbeat`. */
export const heartbeatJobResponseSchema = z.strictObject({
  leaseExpiresAt: z.string(),
  syncToken: z.string().optional(),
})

/** Per-model token/cost usage item reported by a runner on job completion. */
export const jobModelUsageInputSchema = z.strictObject({
  harness: z.string().min(1),
  model: z.string().min(1),
  tokensInput: z.number().int().min(0),
  tokensOutput: z.number().int().min(0),
  tokensCached: z.number().int().min(0).optional(),
  costUsdMicros: z.number().int().min(0).optional(),
  turns: z.number().int().min(1).optional(),
})

/** Request schema for HTTP fallback `POST /api/sandboxes/runners/jobs/:jobId/complete`. */
export const completeJobRequestSchema = z.strictObject({
  leaseToken: z.string().min(1),
  resultFlowPath: z.string().nullable().optional(),
  conversationId: z.string().nullable().optional(),
  tokensInput: z.number().int().min(0).optional(),
  tokensOutput: z.number().int().min(0).optional(),
  tokensCached: z.number().int().min(0).optional(),
  costUsdMicros: z.number().int().min(0).optional(),
  modelUsage: z.array(jobModelUsageInputSchema).optional(),
})

/** Request schema for HTTP fallback `POST /api/sandboxes/runners/jobs/:jobId/fail`. */
export const failJobRequestSchema = z.strictObject({
  leaseToken: z.string().min(1),
  errorMessage: z.string().min(1),
})

// Types -----------------------------------------------------------------------
export type ApiSandboxRunner = z.infer<typeof sandboxRunnerDtoSchema>
export type ApiFlowDispatchJob = z.infer<typeof flowDispatchJobDtoSchema>
export type ApiActiveMachine = z.infer<typeof activeMachineDtoSchema>
export type ApiSandboxPolicy = z.infer<typeof sandboxPolicyDtoSchema>
export type ApiSandboxesOverview = z.infer<typeof sandboxesOverviewResponseSchema>

// API -------------------------------------------------------------------------
/** Contract mapper between `SandboxRunner` rows and `ApiSandboxRunner` payloads. */
export const sandboxRunnerDTO = defineDTO<SandboxRunner, typeof sandboxRunnerDtoSchema>({
  schema: sandboxRunnerDtoSchema,
  toDTO(runner) {
    return {
      id: runner.id,
      organizationId: runner.organizationId,
      userId: runner.userId ?? null,
      sandboxId: runner.sandboxId ?? null,
      environment: runner.environment,
      runnerKey: runner.runnerKey,
      displayName: runner.displayName,
      muxBackend: runner.muxBackend,
      muxSession: runner.muxSession,
      defaultHarness: runner.defaultHarness ?? null,
      maxConcurrency: runner.maxConcurrency,
      activeJobs: runner.activeJobs,
      workstationConfigSha256: runner.workstationConfigSha256 ?? null,
      status: runner.status,
      lastHeartbeatAt: toIsoString(runner.lastHeartbeatAt),
      leaseExpiresAt: toIsoString(runner.leaseExpiresAt),
      createdAt: toIsoString(runner.createdAt),
      updatedAt: toIsoString(runner.updatedAt),
    }
  },
})

/** Contract mapper between `FlowDispatchJob` rows and `ApiFlowDispatchJob` payloads (omits `leaseToken`). */
export const flowDispatchJobDTO = defineDTO<FlowDispatchJob, typeof flowDispatchJobDtoSchema>({
  schema: flowDispatchJobDtoSchema,
  toDTO(job) {
    return {
      id: job.id,
      organizationId: job.organizationId,
      workspaceId: job.workspaceId ?? null,
      workspaceKey: job.workspaceKey,
      targetUserId: job.targetUserId,
      requestedByUserId: job.requestedByUserId,
      flowRunId: job.flowRunId,
      parentFlowRunId: job.parentFlowRunId ?? null,
      executorType: job.executorType,
      executorId: job.executorId,
      attributedUserId: job.attributedUserId ?? null,
      externalAuthorRef: job.externalAuthorRef ?? null,
      repoUrl: job.repoUrl ?? null,
      repoSlug: job.repoSlug ?? null,
      branchName: job.branchName ?? null,
      flowName: job.flowName,
      prompt: job.prompt ?? null,
      command: job.command ?? null,
      sourceKind: job.sourceKind,
      externalRef: job.externalRef ?? null,
      executionTarget: job.executionTarget,
      assignedTarget: job.assignedTarget,
      targetSandboxId: job.targetSandboxId ?? null,
      workstationConfigSha256: job.workstationConfigSha256 ?? null,
      runnerId: job.runnerId ?? null,
      sandboxSessionId: job.sandboxSessionId ?? null,
      muxBackend: job.muxBackend ?? null,
      muxSession: job.muxSession ?? null,
      muxWindow: job.muxWindow ?? null,
      harnessKind: job.harnessKind ?? null,
      conversationId: job.conversationId ?? null,
      status: job.status,
      attemptCount: job.attemptCount,
      maxAttempts: job.maxAttempts,
      errorMessage: job.errorMessage ?? null,
      resultFlowPath: job.resultFlowPath ?? null,
      createdAt: toIsoString(job.createdAt),
      startedAt: job.startedAt ? toIsoString(job.startedAt) : null,
      completedAt: job.completedAt ? toIsoString(job.completedAt) : null,
      updatedAt: toIsoString(job.updatedAt),
    }
  },
})

/** Contract mapper between `SandboxPolicy` rows and `ApiSandboxPolicy` payloads. */
export const sandboxPolicyDTO = defineDTO<SandboxPolicy, typeof sandboxPolicyDtoSchema>({
  schema: sandboxPolicyDtoSchema,
  toDTO(policy) {
    return {
      organizationId: policy.organizationId,
      miseToml: policy.miseToml,
      fnoxToml: policy.fnoxToml ?? null,
      harnessConfigJson: policy.harnessConfigJson ?? null,
      presenceLeaseMs: policy.presenceLeaseMs,
      localJobLeaseMs: policy.localJobLeaseMs,
      remoteJobLeaseMs: policy.remoteJobLeaseMs,
      localInterruptionPolicy: policy.localInterruptionPolicy,
      sha256: policy.sha256,
      updatedByUserId: policy.updatedByUserId ?? null,
      createdAt: toIsoString(policy.createdAt),
      updatedAt: toIsoString(policy.updatedAt),
    }
  },
})

// Helpers ---------------------------------------------------------------------
function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value
}
