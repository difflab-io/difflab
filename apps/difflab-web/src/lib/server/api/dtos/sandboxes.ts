import {
  executionEnvironmentSchema,
  muxBackendSchema,
  sandboxLocalInterruptionPolicySchema,
  sandboxRunnerEnvironmentSchema,
  sandboxRunnerStatusSchema,
  sandboxRuntimeKindSchema,
  type SandboxPolicy,
  type SandboxRunner,
  type WorkstationConfig,
} from 'difflab-db'
import { defineDTO } from 'utils/dto'
import { z } from 'zod'
import type { SandboxesOverview } from '../../sandboxes/runner-service.js'
import { flowDispatchJobDTO, flowDispatchJobDtoSchema } from './flows.js'

// Constants -------------------------------------------------------------------
/** Request schema for `POST /api/sandboxes/:id/release`. */
export const releaseSandboxRequestSchema = z.strictObject({
  hibernate: z.boolean().optional(),
})

/** Response schema for `POST /api/sandboxes/:id/release`. */
export const releaseSandboxResponseSchema = z.strictObject({
  ok: z.literal(true),
})

/** Request schema for `PUT /api/sandboxes/workstations/:orgSlug`. */
export const upsertWorkstationConfigRequestSchema = z.strictObject({
  miseToml: z.string(),
  fnoxToml: z.string().nullable().optional(),
})

/** Serialized workstation config DTO schema. */
export const workstationConfigDtoSchema = z.strictObject({
  id: z.string().min(1),
  organizationId: z.string().min(1),
  workspaceId: z.string().nullable(),
  miseToml: z.string(),
  fnoxToml: z.string().nullable(),
  sha256: z.string().min(1),
  updatedByUserId: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
})

/** Response schema for `GET` / `PUT /api/sandboxes/workstations/:orgSlug`. */
export const workstationConfigResponseSchema = z.strictObject({
  config: workstationConfigDtoSchema.nullable(),
})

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

/** Serialized machine card schema nesting its currently running flows. */
export const activeMachineDtoSchema = z.strictObject({
  kind: z.enum(['workstation', 'sandbox']),
  id: z.string().min(1),
  displayName: z.string().min(1),
  ownerLabel: z.string().nullable(),
  status: z.string().min(1),
  runnerId: z.string().nullable(),
  sandboxId: z.string().nullable(),
  environment: executionEnvironmentSchema.nullable().optional(),
  runtimeKind: sandboxRuntimeKindSchema.nullable().optional(),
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
  environment: executionEnvironmentSchema.optional(),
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

/** Request schema for `POST /api/sandboxes/runners/register`. */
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

/** Response schema for `POST /api/sandboxes/runners/register`. */
export const registerRunnerResponseSchema = z.strictObject({
  runner: sandboxRunnerDtoSchema,
  heartbeatIntervalMs: z.number().int().positive(),
  presenceLeaseTtlMs: z.number().int().positive(),
  jobLeaseTtlMs: z.number().int().positive(),
})

/** Request schema for `POST /api/sandboxes/runners/:runnerId/heartbeat`. */
export const heartbeatRunnerRequestSchema = z.strictObject({
  activeJobs: z.number().int().min(0).optional(),
  status: sandboxRunnerStatusSchema.optional(),
  workstationConfigSha256: z.string().trim().min(1).nullable().optional(),
})

/** Response schema for `POST /api/sandboxes/runners/:runnerId/heartbeat` and `/disconnect`. */
export const runnerStateResponseSchema = z.strictObject({
  runner: sandboxRunnerDtoSchema,
})

// Types -----------------------------------------------------------------------
export type UpsertWorkstationConfigRequest = z.infer<typeof upsertWorkstationConfigRequestSchema>
export type ApiWorkstationConfig = z.infer<typeof workstationConfigDtoSchema>
export type ApiSandboxRunner = z.infer<typeof sandboxRunnerDtoSchema>
export type ApiActiveMachine = z.infer<typeof activeMachineDtoSchema>
export type ApiSandboxPolicy = z.infer<typeof sandboxPolicyDtoSchema>
export type ApiSandboxesOverview = z.infer<typeof sandboxesOverviewResponseSchema>

// API -------------------------------------------------------------------------
/** Contract mapper between domain `WorkstationConfig` rows and API `ApiWorkstationConfig` payloads. */
export const workstationConfigDTO = defineDTO<WorkstationConfig, typeof workstationConfigDtoSchema>(
  {
    schema: workstationConfigDtoSchema,
    toDTO(config) {
      return {
        id: config.id,
        organizationId: config.organizationId,
        workspaceId: config.workspaceId ?? null,
        miseToml: config.miseToml,
        fnoxToml: config.fnoxToml ?? null,
        sha256: config.sha256,
        updatedByUserId: config.updatedByUserId ?? null,
        createdAt: toIsoString(config.createdAt),
        updatedAt: toIsoString(config.updatedAt),
      }
    },
  },
)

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

/** Contract mapper between domain `SandboxesOverview` and `ApiSandboxesOverview` wire payloads. */
export const sandboxesOverviewDTO = defineDTO<
  SandboxesOverview,
  typeof sandboxesOverviewResponseSchema
>({
  schema: sandboxesOverviewResponseSchema,
  toDTO(overview) {
    return {
      organizationId: overview.organizationId,
      organizationSlug: overview.organizationSlug,
      connectedWorkstations: overview.connectedWorkstations.map((machine) => ({
        ...machine,
        runningFlows: machine.runningFlows.map(flowDispatchJobDTO.toDTO),
      })),
      activeSandboxes: overview.activeSandboxes.map((machine) => ({
        ...machine,
        runningFlows: machine.runningFlows.map(flowDispatchJobDTO.toDTO),
      })),
      unassignedJobs: overview.unassignedJobs.map(flowDispatchJobDTO.toDTO),
      activeJobs: overview.activeJobs.map(flowDispatchJobDTO.toDTO),
      policy: sandboxPolicyDTO.toDTO(overview.policy),
      workstation: overview.workstation ? workstationConfigDTO.toDTO(overview.workstation) : null,
    }
  },
})

// Helpers ---------------------------------------------------------------------
function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value
}
