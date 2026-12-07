import { defineModel } from 'utils/model'
import { z } from 'zod'
import { isoTimestampSchema, organizationIdSchema, organizationRoleSchema } from './common.js'
import { isReservedHandle, RESERVED_HANDLES } from './reserved-handles.js'

// Constants -------------------------------------------------------------------
/** Zod schema for organization account kind (`personal` user account or team `org`). */
export const organizationKindSchema = z.enum(['personal', 'org'])

/** Zod schema for globally unique lowercase organization handles/slugs (`2..48` chars, non-reserved). */
export const organizationSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    /^[a-z0-9][a-z0-9-]{1,47}$/,
    'Organization handle must be 2-48 lowercase letters, digits, or hyphens',
  )
  .refine((value) => !RESERVED_HANDLES.has(value), 'Organization handle is reserved')

/** Zod schema for an `organizations` record (mapped directly via Kysely `CamelCasePlugin`). */
export const organizationSchema = z.strictObject({
  id: organizationIdSchema,
  slug: organizationSlugSchema,
  name: z.string().trim().min(1, 'Organization name must be nonempty').max(100),
  kind: organizationKindSchema.default('org'),
  ownerUserId: z.string().min(1).nullable().default(null),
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

/** Account kind for an organization row (`personal` or `org`). */
export type OrganizationKind = z.infer<typeof organizationKindSchema>

/** Cloud `Organization` model shared directly between Kysely and application callers. */
export type Organization = z.infer<typeof organizationSchema>

/** Cloud `OrganizationMember` model shared directly between Kysely and application callers. */
export type OrganizationMember = z.infer<typeof organizationMemberSchema>

// API -------------------------------------------------------------------------
export { isReservedHandle, RESERVED_HANDLES }

/** Model definition for `Organization` records with generic `parse` and `validate`. */
export const OrganizationModel = defineModel({ schema: organizationSchema })

/** Model definition for `OrganizationMember` records with generic `parse` and `validate`. */
export const OrganizationMemberModel = defineModel({ schema: organizationMemberSchema })
