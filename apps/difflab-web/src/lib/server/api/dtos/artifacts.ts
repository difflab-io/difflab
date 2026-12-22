import { z } from 'zod'

// Constants -------------------------------------------------------------------
/** Supported synced artifact kinds. */
export const artifactKindSchema = z.enum([
  'plan',
  'flow',
  'review',
  'explore',
  'blame',
  'rootcause',
  'batch',
])

/** Summary DTO for one artifact returned by `GET /api/workspaces/:key/artifacts`. */
export const artifactSummarySchema = z.object({
  id: z.string(),
  workspaceKey: z.string(),
  repoSlug: z.string(),
  kind: artifactKindSchema,
  slug: z.string(),
  title: z.string(),
  status: z.string().nullable(),
  createdByUserId: z.string().nullable(),
  updatedAt: z.string(),
  fileCount: z.number().int().nonnegative(),
})

/** File payload returned inside an artifact detail response. */
export const artifactFileContentSchema = z.object({
  relativePath: z.string(),
  content: z.string(),
  sizeBytes: z.number().int().nonnegative(),
})

/** Detailed artifact DTO returned by `GET /api/workspaces/:key/artifacts/:kind/:repoSlug/:slug`. */
export const artifactDetailSchema = artifactSummarySchema.extend({
  files: z.array(artifactFileContentSchema),
})

/** Response DTO for `GET /api/workspaces/:key/artifacts`. */
export const listArtifactsResponseSchema = z.object({
  artifacts: z.array(artifactSummarySchema),
})

/** Response DTO for `GET /api/workspaces/:key/artifacts/:kind/:repoSlug/:slug`. */
export const getArtifactResponseSchema = z.object({
  artifact: artifactDetailSchema,
})

// Types -----------------------------------------------------------------------
export type ApiArtifactKind = z.infer<typeof artifactKindSchema>
export type ApiArtifactSummary = z.infer<typeof artifactSummarySchema>
export type ApiArtifactFileContent = z.infer<typeof artifactFileContentSchema>
export type ApiArtifactDetail = z.infer<typeof artifactDetailSchema>
