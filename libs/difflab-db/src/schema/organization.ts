import { defineModel } from 'utils/model'
import { z } from 'zod'
import { isoTimestampSchema, organizationIdSchema, organizationRoleSchema } from './common.js'

// Constants -------------------------------------------------------------------
/** Zod schema for globally unique lowercase organization handles/slugs (`2..48` chars). */
export const organizationSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    /^[a-z0-9][a-z0-9-]{1,47}$/,
    'Organization handle must be 2-48 lowercase letters, digits, or hyphens',
  )

/** Zod schema for an `organizations` record (mapped directly via Kysely `CamelCasePlugin`). */
export const organizationSchema = z.strictObject({
  id: organizationIdSchema,
  slug: organizationSlugSchema,
  name: z.string().trim().min(1, 'Organization name must be nonempty').max(100),
  createdAt: isoTimestampSchema,
})

/** Zod schema for an `organization_members` record (mapped directly via Kysely `CamelCasePlugin`). */
export const organizationMemberSchema = z.strictObject({
  organizationId: organizationIdSchema,
  userId: z.string().min(1),
  role: organizationRoleSchema,
  createdAt: isoTimestampSchema,
})

// Types -----------------------------------------------------------------------
/** Supported role values for an organization member. */
export type OrganizationRole = z.infer<typeof organizationRoleSchema>

/** Cloud `Organization` model shared directly between Kysely and application callers. */
export type Organization = z.infer<typeof organizationSchema>

/** Cloud `OrganizationMember` model shared directly between Kysely and application callers. */
export type OrganizationMember = z.infer<typeof organizationMemberSchema>

// API -------------------------------------------------------------------------
/** Model definition for `Organization` records with generic `parse` and `validate`. */
export const OrganizationModel = defineModel({ schema: organizationSchema })

/** Model definition for `OrganizationMember` records with generic `parse` and `validate`. */
export const OrganizationMemberModel = defineModel({ schema: organizationMemberSchema })
