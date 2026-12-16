import { z } from 'zod'
import { artifactKindSchema, artifactSummarySchema } from './artifacts.js'
import { flowRunSyncInputSchema } from './metrics.js'

// Constants -------------------------------------------------------------------
/** One local file hash entry submitted to `POST /api/workspaces/:key/sync/plan`. */
export const syncFileInputSchema = z.object({
  kind: artifactKindSchema,
  slug: z.string().min(1),
  relativePath: z.string().min(1),
  sha256: z.string().regex(/^[a-f0-9]{64}$/i, 'sha256 must be 64 hex characters'),
  sizeBytes: z.number().int().nonnegative(),
  baseSha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/i)
    .optional(),
})

/** Request DTO for `POST /api/workspaces/:key/sync/plan`. */
export const syncPlanRequestSchema = z.object({
  repoSlug: z.string().min(1),
  prefer: z.enum(['local', 'remote']).optional(),
  files: z.array(syncFileInputSchema),
})

/** Presigned upload instruction returned by `/sync/plan`. */
export const presignedUploadSchema = z.object({
  kind: artifactKindSchema,
  slug: z.string(),
  relativePath: z.string(),
  key: z.string(),
  url: z.string(),
  headers: z.record(z.string(), z.string()),
  expiresAt: z.string(),
})

/** Presigned download instruction returned by `/sync/plan`. */
export const presignedDownloadSchema = z.object({
  kind: artifactKindSchema,
  slug: z.string(),
  relativePath: z.string(),
  sha256: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  key: z.string(),
  url: z.string(),
  headers: z.record(z.string(), z.string()),
  expiresAt: z.string(),
})

/** Conflict entry returned by `/sync/plan` when both local and remote edited a file. */
export const syncConflictSchema = z.object({
  kind: artifactKindSchema,
  slug: z.string(),
  relativePath: z.string(),
  localSha256: z.string(),
  remoteSha256: z.string(),
})

/** Response DTO for `POST /api/workspaces/:key/sync/plan`. */
export const syncPlanResponseSchema = z.object({
  uploads: z.array(presignedUploadSchema),
  downloads: z.array(presignedDownloadSchema),
  conflicts: z.array(syncConflictSchema),
  unchanged: z.array(z.string()),
})

/** One committed artifact manifest submitted to `POST /api/workspaces/:key/sync/commit`. */
export const syncCommitArtifactSchema = z.object({
  kind: artifactKindSchema,
  slug: z.string().min(1),
  title: z.string().min(1),
  status: z.string().nullable(),
  files: z.array(
    z.object({
      relativePath: z.string().min(1),
      sha256: z.string().regex(/^[a-f0-9]{64}$/i),
      sizeBytes: z.number().int().nonnegative(),
    }),
  ),
})

/** Request DTO for `POST /api/workspaces/:key/sync/commit`. */
export const syncCommitRequestSchema = z.object({
  repoSlug: z.string().min(1),
  artifacts: z.array(syncCommitArtifactSchema),
  flowRuns: z.array(flowRunSyncInputSchema).optional(),
})

/** Response DTO for `POST /api/workspaces/:key/sync/commit`. */
export const syncCommitResponseSchema = z.object({
  committed: z.array(artifactSummarySchema),
  acceptedFlowRunIds: z.array(z.string()).default([]),
})

// Types -----------------------------------------------------------------------
export type SyncPlanRequest = z.infer<typeof syncPlanRequestSchema>
export type SyncPlanResponse = z.infer<typeof syncPlanResponseSchema>
export type SyncCommitRequest = z.infer<typeof syncCommitRequestSchema>
export type SyncCommitResponse = z.infer<typeof syncCommitResponseSchema>
