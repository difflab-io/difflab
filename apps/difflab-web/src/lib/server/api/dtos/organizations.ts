import { isReservedHandle, type Organization, type Team, type TeamMember } from 'difflab-db'
import { defineDTO } from 'utils/dto'
import { z } from 'zod'

// Constants -------------------------------------------------------------------
/** Zod schema for a serialized Difflab organization. */
export const organizationSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  kind: z.enum(['personal', 'org']),
  ownerUserId: z.string().nullable(),
  createdAt: z.string(),
})

/** Zod schema for a serialized Difflab team. */
export const teamSchema = z.object({
  id: z.string(),
  organizationId: z.string(),
  slug: z.string(),
  name: z.string(),
  isDefault: z.boolean(),
  createdAt: z.string(),
})

/** Zod schema for a serialized team membership. */
export const teamMemberSchema = z.object({
  teamId: z.string(),
  userId: z.string(),
  organizationId: z.string(),
  role: z.enum(['lead', 'member']),
  createdAt: z.string(),
})

const handleSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    /^[a-z0-9][a-z0-9-]{1,47}$/,
    'Organization handle must be 2-48 lowercase letters, digits, or hyphens',
  )
  .refine((value) => !isReservedHandle(value), 'Organization handle is reserved')

/** Zod schema for `POST /api/organizations` request bodies. */
export const createOrganizationRequestSchema = z.object({
  slug: handleSlugSchema,
  name: z.string().min(1, 'Organization name is required').max(100),
})

/** Zod schema for `POST /api/users/me/personal-account` request bodies. */
export const createPersonalAccountRequestSchema = z.object({
  handle: handleSlugSchema,
  displayName: z.string().trim().min(1).max(100).optional(),
})

/** Zod schema for `POST /api/users/me/personal-account` responses. */
export const createPersonalAccountResponseSchema = z.object({
  organization: organizationSchema,
  defaultTeam: teamSchema,
})

/** Zod schema for `POST /api/organizations` responses. */
export const createOrganizationResponseSchema = z.object({
  organization: organizationSchema,
  defaultTeam: teamSchema,
})

/** Zod schema for `GET /api/organizations` responses. */
export const listOrganizationsResponseSchema = z.object({
  organizations: z.array(organizationSchema),
})

/** Zod schema for `GET /api/organizations/:slug` responses. */
export const getOrganizationResponseSchema = z.object({
  organization: organizationSchema,
})

/** Zod schema for `POST /api/organizations/:slug/teams` request bodies. */
export const createTeamRequestSchema = z.object({
  slug: z
    .string()
    .regex(
      /^[a-z0-9][a-z0-9-]{1,47}$/,
      'Team slug must be 2-48 lowercase letters, digits, or hyphens',
    ),
  name: z.string().min(1, 'Team name is required').max(100),
})

/** Zod schema for `POST /api/organizations/:slug/teams` responses. */
export const createTeamResponseSchema = z.object({
  team: teamSchema,
})

/** Zod schema for `GET /api/organizations/:slug/teams` responses. */
export const listTeamsResponseSchema = z.object({
  teams: z.array(teamSchema),
})

/** Zod schema for `POST /api/organizations/:slug/teams/:teamSlug/members` request bodies. */
export const upsertTeamMemberRequestSchema = z.object({
  userId: z.string().min(1, 'userId is required'),
  role: z.enum(['lead', 'member']).default('member'),
})

/** Zod schema for `POST /api/organizations/:slug/teams/:teamSlug/members` responses. */
export const upsertTeamMemberResponseSchema = z.object({
  member: teamMemberSchema,
})

// Types -----------------------------------------------------------------------
export type ApiOrganization = z.infer<typeof organizationSchema>
export type ApiTeam = z.infer<typeof teamSchema>
export type ApiTeamMember = z.infer<typeof teamMemberSchema>
export type CreateOrganizationRequest = z.infer<typeof createOrganizationRequestSchema>
export type CreatePersonalAccountRequest = z.infer<typeof createPersonalAccountRequestSchema>
export type CreateTeamRequest = z.infer<typeof createTeamRequestSchema>
export type UpsertTeamMemberRequest = z.infer<typeof upsertTeamMemberRequestSchema>

// API -------------------------------------------------------------------------
/** Contract mapper for `Organization` rows. */
export const organizationDTO = defineDTO<Organization, typeof organizationSchema>({
  schema: organizationSchema,
  toDTO(org) {
    return {
      id: org.id,
      slug: org.slug,
      name: org.name,
      kind: org.kind,
      ownerUserId: org.ownerUserId,
      createdAt: org.createdAt,
    }
  },
})

/** Contract mapper for `Team` rows. */
export const teamDTO = defineDTO<Team, typeof teamSchema>({
  schema: teamSchema,
  toDTO(team) {
    return {
      id: team.id,
      organizationId: team.organizationId,
      slug: team.slug,
      name: team.name,
      isDefault: team.isDefault,
      createdAt: team.createdAt,
    }
  },
})

/** Contract mapper for `TeamMember` rows. */
export const teamMemberDTO = defineDTO<TeamMember, typeof teamMemberSchema>({
  schema: teamMemberSchema,
  toDTO(member) {
    return {
      teamId: member.teamId,
      userId: member.userId,
      organizationId: member.organizationId,
      role: member.role,
      createdAt: member.createdAt,
    }
  },
})
