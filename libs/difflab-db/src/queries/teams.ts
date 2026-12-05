import { randomUUID } from 'node:crypto'
import type { Kysely } from 'kysely'
import { isUniqueConstraintError, type DatabaseConfig } from '../db.js'
import {
  DifflabDbError,
  TeamConflictError,
  TeamNotFoundError,
  WorkspaceValidationError,
} from '../errors.js'
import {
  TeamMemberModel,
  TeamModel,
  type DifflabDatabase,
  type Team,
  type TeamMember,
  type TeamRole,
} from '../schema/index.js'

// API -------------------------------------------------------------------------
/** Create cloud team and team-membership queries bound to a PostgreSQL Kysely instance. */
export function createTeamQueries(db: Kysely<DifflabDatabase>, dialect: DatabaseConfig['dialect']) {
  const assertCloudDialect = () => {
    if (dialect !== 'postgres') {
      throw new DifflabDbError('Team queries require a PostgreSQL database')
    }
  }

  return {
    async createTeam(input: {
      id?: string
      organizationId: string
      slug: string
      name: string
    }): Promise<Team> {
      assertCloudDialect()
      const validated = TeamModel.validate({
        id: input.id ?? randomUUID(),
        organizationId: input.organizationId,
        slug: input.slug,
        name: input.name,
        isDefault: false,
        createdAt: new Date().toISOString(),
      })
      if (!validated.ok) {
        throw new WorkspaceValidationError(validated.error, { cause: validated.cause })
      }
      const team = validated.data
      try {
        await db.insertInto('teams').values(team).execute()
        return team
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          throw new TeamConflictError(`Team already exists: ${team.slug}`, { cause: error })
        }
        throw error
      }
    },

    async listTeams(organizationId: string): Promise<Team[]> {
      assertCloudDialect()
      return await db
        .selectFrom('teams')
        .selectAll()
        .where('organizationId', '=', organizationId)
        .orderBy('isDefault', 'desc')
        .orderBy('slug', 'asc')
        .execute()
    },

    async getTeamBySlug(organizationId: string, slug: string): Promise<Team | null> {
      assertCloudDialect()
      const row = await db
        .selectFrom('teams')
        .selectAll()
        .where('organizationId', '=', organizationId)
        .where('slug', '=', slug.trim().toLowerCase())
        .executeTakeFirst()
      return row ?? null
    },

    async getDefaultTeam(organizationId: string): Promise<Team> {
      assertCloudDialect()
      const row = await db
        .selectFrom('teams')
        .selectAll()
        .where('organizationId', '=', organizationId)
        .where('isDefault', '=', true)
        .executeTakeFirst()
      if (!row) {
        throw new TeamNotFoundError(`default@${organizationId}`)
      }
      return row
    },

    async upsertTeamMember(input: {
      teamId: string
      userId: string
      organizationId: string
      role: TeamRole
    }): Promise<TeamMember> {
      assertCloudDialect()
      const validated = TeamMemberModel.validate({
        teamId: input.teamId,
        userId: input.userId,
        organizationId: input.organizationId,
        role: input.role,
        createdAt: new Date().toISOString(),
      })
      if (!validated.ok) {
        throw new WorkspaceValidationError(validated.error, { cause: validated.cause })
      }
      const candidate = validated.data
      return await db
        .insertInto('team_members')
        .values(candidate)
        .onConflict((oc) => oc.columns(['teamId', 'userId']).doUpdateSet({ role: input.role }))
        .returningAll()
        .executeTakeFirstOrThrow()
    },

    async listTeamMembers(teamId: string): Promise<TeamMember[]> {
      assertCloudDialect()
      return await db
        .selectFrom('team_members')
        .selectAll()
        .where('teamId', '=', teamId)
        .orderBy('createdAt', 'asc')
        .execute()
    },
  }
}
