import { defineModel } from 'utils/model'
import { z } from 'zod'
import { isoTimestampSchema } from './common.js'
import { isReservedHandle, organizationSlugSchema } from './organization.js'

// Constants -------------------------------------------------------------------
/** Default fallback handle used when no valid Git profile handle can be derived locally. */
export const DEFAULT_LOCAL_HANDLE = 'local-dev'

/** Zod schema for how the local profile handle was sourced. */
export const localProfileSourceSchema = z.enum(['git', 'custom', 'fallback'])

/** Zod schema for the single-row `local_profile` table. */
export const localProfileSchema = z.strictObject({
  id: z.literal('default'),
  handle: organizationSlugSchema,
  displayName: z.string().trim().min(1).max(100),
  email: z.string().trim().toLowerCase().nullable(),
  source: localProfileSourceSchema,
  updatedAt: isoTimestampSchema,
})

// Types -----------------------------------------------------------------------
/** Source of a local developer handle (`git`, `custom`, or `fallback`). */
export type LocalProfileSource = z.infer<typeof localProfileSourceSchema>

/** Persisted single-row `local_profile` model for local mode. */
export type LocalProfile = z.infer<typeof localProfileSchema>

// API -------------------------------------------------------------------------
/** Model definition for `local_profile` records. */
export const LocalProfileModel = defineModel({ schema: localProfileSchema })

/** Normalize a raw Git name or email into a valid non-reserved Difflab handle (`2..48` chars). */
export function normalizeLocalHandle(raw?: string | null): string | null {
  if (!raw) return null
  const base = raw.includes('@') ? raw.slice(0, raw.indexOf('@')) : raw
  const slug = base
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/, '')
  if (slug.length < 2) return null
  if (isReservedHandle(slug)) return null
  return slug
}
