import { defineModel } from 'utils/model'
import { z } from 'zod'
import { isoTimestampSchema, organizationIdSchema, teamRoleSchema } from './common.js'

// Constants -------------------------------------------------------------------
/** Zod schema for lowercase URL-safe team slugs (`2..48` chars, unique per organization). */
export const teamSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    /^[a-z0-9][a-z0-9-]{1,47}$/,
    'Team slug must be 2-48 lowercase letters, digits, or hyphens',
  )

/** Zod schema for a `teams` record (mapped directly via Kysely `CamelCasePlugin`). */
export const teamSchema = z.strictObject({
  id: z.string().min(1),
  organizationId: organizationIdSchema,
  slug: teamSlugSchema,
  name: z.string().trim().min(1, 'Team name must be nonempty').max(100),
  isDefault: z.boolean(),
  createdAt: isoTimestampSchema,
})

/** Zod schema for a `team_members` record (mapped directly via Kysely `CamelCasePlugin`). */
export const teamMemberSchema = z.strictObject({
  teamId: z.string().min(1),
  userId: z.string().min(1),
  organizationId: organizationIdSchema,
  role: teamRoleSchema,
  createdAt: isoTimestampSchema,
})

// Types -----------------------------------------------------------------------
/** Supported role values for a team member. */
export type TeamRole = z.infer<typeof teamRoleSchema>

/** Cloud `Team` model shared directly between Kysely and application callers. */
export type Team = z.infer<typeof teamSchema>

/** Cloud `TeamMember` model shared directly between Kysely and application callers. */
export type TeamMember = z.infer<typeof teamMemberSchema>

// API -------------------------------------------------------------------------
/** Model definition for `Team` records with generic `parse` and `validate`. */
export const TeamModel = defineModel({ schema: teamSchema })

/** Model definition for `TeamMember` records with generic `parse` and `validate`. */
export const TeamMemberModel = defineModel({ schema: teamMemberSchema })
