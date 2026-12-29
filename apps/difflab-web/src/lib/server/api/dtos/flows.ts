import {
  dispatchAssignedTargetSchema,
  dispatchExecutionTargetSchema,
  dispatchSourceKindSchema,
  executorTypeSchema,
  flowDispatchJobStatusSchema,
  muxBackendSchema,
  type FlowDispatchJob,
} from 'difflab-db'
import { defineDTO } from 'utils/dto'
import { z } from 'zod'

// Constants -------------------------------------------------------------------
/** Serialized flow dispatch job DTO schema (omits lease tokens and internal DB routing columns). */
export const flowDispatchJobDtoSchema = z.strictObject({
  id: z.string().min(1),
  flowRunId: z.string().min(1),
  workspaceKey: z.string().min(1),
  flowName: z.string().min(1),
  assignedTarget: dispatchAssignedTargetSchema,
  runnerId: z.string().nullable(),
  status: flowDispatchJobStatusSchema,
  prompt: z.string().nullable(),
  command: z.string().nullable(),
  repoUrl: z.string().nullable(),
  repoSlug: z.string().nullable(),
  branchName: z.string().nullable(),
  externalRef: z.string().nullable(),
  executorType: executorTypeSchema,
  executorId: z.string().min(1),
  attributedUserId: z.string().nullable(),
  externalAuthorRef: z.string().nullable(),
  muxWindow: z.string().nullable(),
  harnessKind: z.string().nullable(),
  conversationId: z.string().nullable(),
  errorMessage: z.string().nullable(),
  resultFlowPath: z.string().nullable(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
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
  idempotencyKey: z.string().trim().min(1).nullable().optional(),
  dedupeKey: z.string().trim().min(1).nullable().optional(),
  jobKind: z.enum(['sandbox_flow', 'ci_job']).optional(),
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
  }),
})

/** Response schema for `GET /api/sandboxes/dispatch/:jobId` and `POST /api/sandboxes/dispatch/:jobId/retry`. */
export const dispatchJobResponseSchema = z.strictObject({
  job: flowDispatchJobDtoSchema,
})

/** Request schema for `POST /api/sandboxes/dispatch/:jobId/cancel`. */
export const cancelDispatchJobRequestSchema = z.strictObject({
  reason: z.string().trim().min(1).optional(),
})

/** Response schema for `POST /api/sandboxes/dispatch/:jobId/cancel`. */
export const cancelDispatchJobResponseSchema = z.strictObject({
  job: flowDispatchJobDtoSchema,
  canceled: z.boolean(),
})

/** Request schema for `POST /api/sandboxes/dispatch/:jobId/retry`. */
export const retryDispatchJobRequestSchema = z.strictObject({
  assignedTarget: dispatchAssignedTargetSchema.optional(),
})

// Types -----------------------------------------------------------------------
/** Wire representation of a dispatched flow job. */
export type ApiFlowDispatchJob = z.infer<typeof flowDispatchJobDtoSchema>

// API -------------------------------------------------------------------------
/** Contract mapper between `FlowDispatchJob` rows and `ApiFlowDispatchJob` payloads. */
export const flowDispatchJobDTO = defineDTO<FlowDispatchJob, typeof flowDispatchJobDtoSchema>({
  schema: flowDispatchJobDtoSchema,
  toDTO(job) {
    return {
      id: job.id,
      flowRunId: job.flowRunId,
      workspaceKey: job.workspaceKey,
      flowName: job.flowName,
      assignedTarget: job.assignedTarget,
      runnerId: job.runnerId ?? null,
      status: job.status,
      prompt: job.prompt ?? null,
      command: job.command ?? null,
      repoUrl: job.repoUrl ?? null,
      repoSlug: job.repoSlug ?? null,
      branchName: job.branchName ?? null,
      externalRef: job.externalRef ?? null,
      executorType: job.executorType,
      executorId: job.executorId,
      attributedUserId: job.attributedUserId ?? null,
      externalAuthorRef: job.externalAuthorRef ?? null,
      muxWindow: job.muxWindow ?? null,
      harnessKind: job.harnessKind ?? null,
      conversationId: job.conversationId ?? null,
      errorMessage: job.errorMessage ?? null,
      resultFlowPath: job.resultFlowPath ?? null,
      createdAt: toIsoString(job.createdAt),
      startedAt: job.startedAt ? toIsoString(job.startedAt) : null,
      completedAt: job.completedAt ? toIsoString(job.completedAt) : null,
    }
  },
})

// Helpers ---------------------------------------------------------------------
function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value
}
