import { defineModel } from 'utils/model'
import { z } from 'zod'
import { isoTimestampSchema, organizationIdSchema } from './common.js'

// Constants -------------------------------------------------------------------
/** Orthogonal execution environment (`local` workstation or `remote` sandbox). */
export const executionEnvironmentSchema = z.enum(['local', 'remote'])

/** Orthogonal sandbox isolation runtime kind (`host`, `docker`, `k8s-job`, or `agent-sandbox`). */
export const sandboxRuntimeKindSchema = z.enum(['host', 'docker', 'k8s-job', 'agent-sandbox'])

/** Requested execution target preference (`auto`, `local`, or `remote`). */
export const executionTargetEnvironmentSchema = z.enum(['auto', 'local', 'remote'])

/** Workload kind seam supported by `execution_jobs`. */
export const executionJobKindSchema = z.enum(['sandbox_flow', 'ci_job'])

/** Lifecycle state of a job in `execution_jobs`. */
export const executionJobStatusSchema = z.enum([
  'queued',
  'leased',
  'running',
  'completed',
  'failed',
  'canceled',
  'interrupted',
])

/** Lifecycle state of a provisioned sandbox in `execution_sandboxes`. */
export const executionSandboxStatusSchema = z.enum([
  'provisioning',
  'ready',
  'hibernated',
  'terminated',
])

/** Presence state of an outbound runner in `execution_runners`. */
export const executionRunnerStatusSchema = z.enum(['online', 'draining', 'offline', 'revoked'])

/** Delivery audit state of outbound `standardwebhooks` job callbacks. */
export const callbackStatusSchema = z.enum(['pending', 'delivered', 'failed'])

/** Mux backend reported by a runner (`herdr`, `tmux`, or `none` for headless containers). */
export const executionMuxBackendSchema = z.enum(['herdr', 'tmux', 'none'])

/** Zod schema for isolated `execution_runners` rows. */
export const executionRunnerSchema = z.strictObject({
  id: z.string().min(1),
  organizationId: organizationIdSchema,
  userId: z.string().min(1).nullable().default(null),
  sandboxId: z.string().min(1).nullable().default(null),
  runnerKey: z.string().min(1),
  displayName: z.string().min(1),
  environment: executionEnvironmentSchema,
  runtimeKind: sandboxRuntimeKindSchema,
  muxBackend: executionMuxBackendSchema.default('none'),
  maxConcurrency: z.number().int().min(1).default(2),
  activeJobs: z.number().int().min(0).default(0),
  status: executionRunnerStatusSchema.default('online'),
  lastHeartbeatAt: isoTimestampSchema,
  presenceExpiresAt: isoTimestampSchema,
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
})

/** Zod schema for isolated `execution_sandboxes` rows. */
export const executionSandboxSchema = z.strictObject({
  id: z.string().min(1),
  organizationId: organizationIdSchema,
  workspaceId: z.string().min(1).nullable().default(null),
  environment: executionEnvironmentSchema.default('remote'),
  runtimeKind: sandboxRuntimeKindSchema,
  externalRef: z.string().min(1),
  runtimeClass: z.string().min(1).default('default'),
  image: z.string().min(1).nullable().default(null),
  status: executionSandboxStatusSchema.default('provisioning'),
  lastActiveAt: isoTimestampSchema.nullable().default(null),
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
})

/** Zod schema for isolated `execution_jobs` rows. */
export const executionJobSchema = z.strictObject({
  id: z.string().min(1),
  organizationId: organizationIdSchema,
  workspaceId: z.string().min(1).nullable().default(null),
  workspaceKey: z.string().min(1),
  flowRunId: z.string().min(1),
  parentFlowRunId: z.string().min(1).nullable().default(null),
  targetUserId: z.string().min(1).nullable().default(null),
  requestedByUserId: z.string().min(1).nullable().default(null),
  idempotencyKey: z.string().min(1),
  dedupeKey: z.string().min(1).nullable().default(null),
  jobKind: executionJobKindSchema.default('sandbox_flow'),
  flowName: z.string().min(1),
  prompt: z.string().nullable().default(null),
  command: z.string().nullable().default(null),
  repoUrl: z.string().min(1).nullable().default(null),
  repoSlug: z.string().min(1).nullable().default(null),
  branchName: z.string().min(1).nullable().default(null),
  sourceKind: z.string().min(1).default('web'),
  externalRef: z.string().min(1).nullable().default(null),
  targetEnvironment: executionTargetEnvironmentSchema.default('auto'),
  assignedEnvironment: executionEnvironmentSchema.nullable().default(null),
  runtimeKind: sandboxRuntimeKindSchema.nullable().default(null),
  runnerId: z.string().min(1).nullable().default(null),
  sandboxId: z.string().min(1).nullable().default(null),
  sandboxExternalRef: z.string().min(1).nullable().default(null),
  status: executionJobStatusSchema.default('queued'),
  currentPhase: z.string().min(1).nullable().default(null),
  leaseToken: z.string().min(1).nullable().default(null),
  leaseExpiresAt: isoTimestampSchema.nullable().default(null),
  attemptCount: z.number().int().min(0).default(0),
  maxAttempts: z.number().int().min(1).default(3),
  syncToken: z.string().min(1).nullable().default(null),
  callbackUrl: z.string().min(1).nullable().default(null),
  callbackStatus: callbackStatusSchema.default('pending'),
  callbackAttempts: z.number().int().min(0).default(0),
  callbackLastError: z.string().nullable().default(null),
  exitCode: z.number().int().nullable().default(null),
  errorMessage: z.string().nullable().default(null),
  logTail: z.string().nullable().default(null),
  usageJson: z.string().nullable().default(null),
  metadataJson: z.string().nullable().default(null),
  requestId: z.string().min(1).nullable().default(null),
  image: z.string().min(1).nullable().default(null),
  localGraceUntil: isoTimestampSchema.nullable().default(null),
  createdAt: isoTimestampSchema,
  startedAt: isoTimestampSchema.nullable().default(null),
  completedAt: isoTimestampSchema.nullable().default(null),
  updatedAt: isoTimestampSchema,
})

// Types -----------------------------------------------------------------------
export type ExecutionEnvironment = z.infer<typeof executionEnvironmentSchema>
export type SandboxRuntimeKind = z.infer<typeof sandboxRuntimeKindSchema>
export type ExecutionTargetEnvironment = z.infer<typeof executionTargetEnvironmentSchema>
export type ExecutionJobKind = z.infer<typeof executionJobKindSchema>
export type ExecutionJobStatus = z.infer<typeof executionJobStatusSchema>
export type ExecutionSandboxStatus = z.infer<typeof executionSandboxStatusSchema>
export type ExecutionRunnerStatus = z.infer<typeof executionRunnerStatusSchema>
export type CallbackStatus = z.infer<typeof callbackStatusSchema>
export type ExecutionMuxBackend = z.infer<typeof executionMuxBackendSchema>
export type ExecutionRunner = z.infer<typeof executionRunnerSchema>
export type ExecutionSandbox = z.infer<typeof executionSandboxSchema>
export type ExecutionJob = z.infer<typeof executionJobSchema>

// API -------------------------------------------------------------------------
/** Model definition for isolated `execution_runners` rows. */
export const ExecutionRunnerModel = defineModel({ schema: executionRunnerSchema })

/** Model definition for isolated `execution_sandboxes` rows. */
export const ExecutionSandboxModel = defineModel({ schema: executionSandboxSchema })

/** Model definition for isolated `execution_jobs` rows. */
export const ExecutionJobModel = defineModel({ schema: executionJobSchema })
