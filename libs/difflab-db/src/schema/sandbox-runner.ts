import { defineModel } from 'utils/model'
import { z } from 'zod'
import { executorTypeSchema } from './attribution.js'
import { isoTimestampSchema, organizationIdSchema } from './common.js'
import { muxBackendSchema } from './sandbox.js'

// Constants -------------------------------------------------------------------
/** Default runner presence lease window (60 seconds). */
export const DEFAULT_RUNNER_PRESENCE_LEASE_MS = 60_000

/** Default in-flight local job lease window (5 minutes). */
export const DEFAULT_LOCAL_JOB_LEASE_MS = 300_000

/** Default in-flight remote job lease window (2 minutes). */
export const DEFAULT_REMOTE_JOB_LEASE_MS = 120_000

/** Execution environment reported by a connected sandbox runner daemon. */
export const sandboxRunnerEnvironmentSchema = z.enum(['local', 'remote'])

/** Presence lifecycle state for a connected sandbox runner daemon. */
export const sandboxRunnerStatusSchema = z.enum(['online', 'draining', 'offline'])

/** Requested execution routing preference on a dispatched flow job. */
export const dispatchExecutionTargetSchema = z.enum(['auto', 'local', 'remote'])

/** Resolved queue target currently assigned to a dispatched flow job. */
export const dispatchAssignedTargetSchema = z.enum(['local', 'remote'])

/** Origin that triggered a dispatched flow job. */
export const dispatchSourceKindSchema = z.enum(['web', 'cli', 'webhook', 'ticket'])

/** Lifecycle status of a dispatched flow job in `flow_dispatch_jobs`. */
export const flowDispatchJobStatusSchema = z.enum([
  'queued',
  'claimed',
  'running',
  'completed',
  'failed',
  'interrupted',
  'canceled',
])

/** Policy applied when an in-flight local job lease expires while the laptop is offline. */
export const sandboxLocalInterruptionPolicySchema = z.enum(['mark-interrupted', 'failover-remote'])

/** Zod schema for `sandbox_runners` rows (mapped via Kysely `CamelCasePlugin`). */
export const sandboxRunnerSchema = z.strictObject({
  id: z.string().min(1),
  organizationId: organizationIdSchema,
  userId: z.string().min(1).nullable().default(null),
  sandboxId: z.string().min(1).nullable().default(null),
  environment: sandboxRunnerEnvironmentSchema,
  runnerKey: z.string().min(1),
  displayName: z.string().min(1),
  muxBackend: muxBackendSchema,
  muxSession: z.string().min(1).default('difflab-flows'),
  defaultHarness: z.string().min(1).nullable().default(null),
  maxConcurrency: z.number().int().min(1),
  activeJobs: z.number().int().min(0).default(0),
  workstationConfigSha256: z.string().min(1).nullable().default(null),
  status: sandboxRunnerStatusSchema,
  lastHeartbeatAt: isoTimestampSchema,
  leaseExpiresAt: isoTimestampSchema,
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
})

/** Zod schema for `flow_dispatch_jobs` rows (mapped via Kysely `CamelCasePlugin`). */
export const flowDispatchJobSchema = z.strictObject({
  id: z.string().min(1),
  organizationId: organizationIdSchema,
  workspaceId: z.string().min(1).nullable().default(null),
  workspaceKey: z.string().min(1),
  targetUserId: z.string().min(1),
  requestedByUserId: z.string().min(1),
  flowRunId: z.string().min(1),
  parentFlowRunId: z.string().min(1).nullable().default(null),
  executorType: executorTypeSchema.default('bot'),
  executorId: z.string().min(1).default('bot_local'),
  attributedUserId: z.string().min(1).nullable().default(null),
  externalAuthorRef: z.string().min(1).nullable().default(null),
  repoUrl: z.string().min(1).nullable().default(null),
  repoSlug: z.string().min(1).nullable().default(null),
  branchName: z.string().min(1).nullable().default(null),
  flowName: z.string().min(1),
  prompt: z.string().nullable().default(null),
  command: z.string().nullable().default(null),
  sourceKind: dispatchSourceKindSchema,
  externalRef: z.string().min(1).nullable().default(null),
  executionTarget: dispatchExecutionTargetSchema,
  assignedTarget: dispatchAssignedTargetSchema,
  targetSandboxId: z.string().min(1).nullable().default(null),
  workstationConfigSha256: z.string().min(1).nullable().default(null),
  runnerId: z.string().min(1).nullable().default(null),
  sandboxSessionId: z.string().min(1).nullable().default(null),
  muxBackend: muxBackendSchema.nullable().default(null),
  muxSession: z.string().min(1).nullable().default(null),
  muxWindow: z.string().min(1).nullable().default(null),
  harnessKind: z.string().min(1).nullable().default(null),
  conversationId: z.string().min(1).nullable().default(null),
  status: flowDispatchJobStatusSchema,
  leaseToken: z.string().min(1).nullable().default(null),
  leaseExpiresAt: isoTimestampSchema.nullable().default(null),
  attemptCount: z.number().int().min(0).default(0),
  maxAttempts: z.number().int().min(1).default(3),
  errorMessage: z.string().nullable().default(null),
  resultFlowPath: z.string().nullable().default(null),
  createdAt: isoTimestampSchema,
  startedAt: isoTimestampSchema.nullable().default(null),
  completedAt: isoTimestampSchema.nullable().default(null),
  updatedAt: isoTimestampSchema,
})

/** Zod schema for shared `sandbox_policies` rows (organization-scoped lease, harness, and tool defaults). */
export const sandboxPolicySchema = z.strictObject({
  organizationId: organizationIdSchema,
  miseToml: z.string().default(''),
  fnoxToml: z.string().nullable().default(null),
  harnessConfigJson: z.string().nullable().default(null),
  presenceLeaseMs: z.number().int().min(1_000).default(DEFAULT_RUNNER_PRESENCE_LEASE_MS),
  localJobLeaseMs: z.number().int().min(1_000).default(DEFAULT_LOCAL_JOB_LEASE_MS),
  remoteJobLeaseMs: z.number().int().min(1_000).default(DEFAULT_REMOTE_JOB_LEASE_MS),
  localInterruptionPolicy: sandboxLocalInterruptionPolicySchema.default('mark-interrupted'),
  sha256: z.string().min(1),
  updatedByUserId: z.string().min(1).nullable().default(null),
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
})

// Types -----------------------------------------------------------------------
/** Execution environment of a sandbox runner (`local` or `remote`). */
export type SandboxRunnerEnvironment = z.infer<typeof sandboxRunnerEnvironmentSchema>

/** Presence status of a sandbox runner (`online`, `draining`, or `offline`). */
export type SandboxRunnerStatus = z.infer<typeof sandboxRunnerStatusSchema>

/** Requested execution routing target (`auto`, `local`, or `remote`). */
export type DispatchExecutionTarget = z.infer<typeof dispatchExecutionTargetSchema>

/** Assigned target queue (`local` or `remote`). */
export type DispatchAssignedTarget = z.infer<typeof dispatchAssignedTargetSchema>

/** Trigger source kind for a dispatched flow job. */
export type DispatchSourceKind = z.infer<typeof dispatchSourceKindSchema>

/** Lifecycle state of a dispatched flow job. */
export type FlowDispatchJobStatus = z.infer<typeof flowDispatchJobStatusSchema>

/** Policy applied when an in-flight local job lease expires while the workstation is offline. */
export type SandboxLocalInterruptionPolicy = z.infer<typeof sandboxLocalInterruptionPolicySchema>

/** Connected or recently disconnected sandbox runner daemon record. */
export type SandboxRunner = z.infer<typeof sandboxRunnerSchema>

/** Durable flow dispatch queue record. */
export type FlowDispatchJob = z.infer<typeof flowDispatchJobSchema>

/** Organization-scoped sandbox runner policy and workstation defaults. */
export type SandboxPolicy = z.infer<typeof sandboxPolicySchema>

// API -------------------------------------------------------------------------
/** Model definition for `SandboxRunner` records. */
export const SandboxRunnerModel = defineModel({ schema: sandboxRunnerSchema })

/** Model definition for `FlowDispatchJob` records. */
export const FlowDispatchJobModel = defineModel({ schema: flowDispatchJobSchema })

/** Model definition for `SandboxPolicy` records. */
export const SandboxPolicyModel = defineModel({ schema: sandboxPolicySchema })
