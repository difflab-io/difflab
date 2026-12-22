import { defineModel } from 'utils/model'
import { z } from 'zod'
import { isoTimestampSchema, organizationIdSchema, workspaceKeySchema } from './common.js'

// Constants -------------------------------------------------------------------
/** Zod schema for supported `.difflab/` artifact kinds. */
export const artifactKindSchema = z.enum([
  'plan',
  'flow',
  'review',
  'explore',
  'blame',
  'rootcause',
  'batch',
])

/** Zod schema for a single file entry inside an artifact's synced manifest. */
export const artifactFileEntrySchema = z.strictObject({
  relativePath: z.string().min(1),
  sha256: z.string().regex(/^[a-f0-9]{64}$/i, 'File hash must be a 64-char hex SHA-256'),
  sizeBytes: z.number().int().nonnegative(),
  updatedAt: isoTimestampSchema,
})

/** Zod schema for an `artifacts` database row (manifestJson stored as serialized JSON string). */
export const artifactRowSchema = z.strictObject({
  id: z.string().min(1),
  organizationId: organizationIdSchema,
  workspaceId: z.string().min(1),
  workspaceKey: workspaceKeySchema,
  repoSlug: z.string().min(1),
  kind: artifactKindSchema,
  slug: z.string().min(1),
  title: z.string().min(1),
  status: z.string().nullable(),
  createdByUserId: z.string().min(1),
  updatedByUserId: z.string().min(1).nullable(),
  manifestJson: z.string(),
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
})

// Types -----------------------------------------------------------------------
/** Supported synced artifact kinds. */
export type ArtifactKind = z.infer<typeof artifactKindSchema>

/** One file entry inside an artifact manifest. */
export type ArtifactFileEntry = z.infer<typeof artifactFileEntrySchema>

/** Persisted `artifacts` database row mapped via Kysely `CamelCasePlugin`. */
export type ArtifactRow = z.infer<typeof artifactRowSchema>

/** Hydrated artifact record with parsed `files` manifest array. */
export type ArtifactRecord = Omit<ArtifactRow, 'manifestJson'> & {
  files: ArtifactFileEntry[]
}

// API -------------------------------------------------------------------------
/** Model definition for `artifacts` rows. */
export const ArtifactModel = defineModel({ schema: artifactRowSchema })

/** Parse a stored `manifestJson` string into typed `ArtifactFileEntry[]`. */
export function parseArtifactManifest(raw: string): ArtifactFileEntry[] {
  try {
    const parsed = JSON.parse(raw)
    const validated = z.array(artifactFileEntrySchema).safeParse(parsed)
    return validated.success ? validated.data : []
  } catch {
    return []
  }
}
