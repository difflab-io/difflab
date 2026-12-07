import { randomUUID } from 'node:crypto'
import type { Kysely } from 'kysely'
import { isUniqueConstraintError, type DatabaseConfig } from '../db.js'
import { DifflabDbError, OrganizationConflictError, WorkspaceValidationError } from '../errors.js'
import {
  OrganizationMemberModel,
  OrganizationModel,
  TeamMemberModel,
  TeamModel,
  type DifflabDatabase,
  type Organization,
  type OrganizationKind,
  type OrganizationMember,
  type OrganizationRole,
  type Team,
} from '../schema/index.js'

// Types -----------------------------------------------------------------------
/** Result returned when creating an organization together with its automatic default team. */
export type CreatedOrganization = {
  organization: Organization
  defaultTeam: Team
}

// API -------------------------------------------------------------------------
/** Create cloud organization and membership queries bound to a PostgreSQL Kysely instance. */
export function createOrganizationQueries(
  db: Kysely<DifflabDatabase>,
  dialect: DatabaseConfig['dialect'],
) {
  const assertCloudDialect = () => {
    if (dialect !== 'postgres') {
      throw new DifflabDbError('Organization queries require a PostgreSQL database')
    }
  }

  return {
    async createOrganization(input: {
      id?: string
      slug: string
      name: string
      kind?: OrganizationKind
      ownerUserId?: string | null
    }): Promise<CreatedOrganization> {
      assertCloudDialect()
      const now = new Date().toISOString()
      const kind: OrganizationKind = input.kind ?? 'org'
      const validated = OrganizationModel.validate({
        id: input.id ?? randomUUID(),
        slug: input.slug,
        name: input.name,
        kind,
        ownerUserId: kind === 'personal' ? (input.ownerUserId ?? null) : null,
        createdAt: now,
      })
      if (!validated.ok) {
        throw new WorkspaceValidationError(validated.error, { cause: validated.cause })
      }
      const organization = validated.data
      const defaultTeamValidated = TeamModel.validate({
        id: randomUUID(),
        organizationId: organization.id,
        slug: 'default',
        name: 'Default',
        isDefault: true,
        createdAt: now,
      })
      if (!defaultTeamValidated.ok) {
        throw new WorkspaceValidationError(defaultTeamValidated.error, {
          cause: defaultTeamValidated.cause,
        })
      }
      const defaultTeam = defaultTeamValidated.data

      try {
        return await db.transaction().execute(async (tx) => {
          await tx.insertInto('organizations').values(organization).execute()
          await tx.insertInto('teams').values(defaultTeam).execute()

          if (input.ownerUserId) {
            const ownerMember = OrganizationMemberModel.parse({
              organizationId: organization.id,
              userId: input.ownerUserId,
              role: 'owner',
              createdAt: now,
            })
            await tx.insertInto('organization_members').values(ownerMember).execute()

            const teamMember = TeamMemberModel.parse({
              teamId: defaultTeam.id,
              userId: input.ownerUserId,
              organizationId: organization.id,
              role: 'lead',
              createdAt: now,
            })
            await tx.insertInto('team_members').values(teamMember).execute()

            if (kind === 'personal') {
              await tx
                .updateTable('users')
                .set({ username: organization.slug })
                .where('id', '=', input.ownerUserId)
                .execute()
            }
          }

          return { organization, defaultTeam }
        })
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          throw new OrganizationConflictError(`Organization already exists: ${organization.slug}`, {
            cause: error,
          })
        }
        throw error
      }
    },

    async getOrganizationById(id: string): Promise<Organization | null> {
      assertCloudDialect()
      const row = await db
        .selectFrom('organizations')
        .selectAll()
        .where('id', '=', id.trim())
        .executeTakeFirst()
      return row ?? null
    },

    async getOrganizationBySlug(slug: string): Promise<Organization | null> {
      assertCloudDialect()
      const row = await db
        .selectFrom('organizations')
        .selectAll()
        .where('slug', '=', slug.trim().toLowerCase())
        .executeTakeFirst()
      return row ?? null
    },

    async listOrganizationsForUser(userId: string): Promise<Organization[]> {
      assertCloudDialect()
      return await db
        .selectFrom('organizations')
        .innerJoin(
          'organization_members',
          'organization_members.organizationId',
          'organizations.id',
        )
        .selectAll('organizations')
        .where('organization_members.userId', '=', userId)
        .orderBy('organizations.createdAt', 'asc')
        .execute()
    },

    async upsertMember(input: {
      organizationId: string
      userId: string
      role: OrganizationRole
    }): Promise<OrganizationMember> {
      assertCloudDialect()
      const now = new Date().toISOString()
      const validated = OrganizationMemberModel.validate({
        organizationId: input.organizationId,
        userId: input.userId,
        role: input.role,
        createdAt: now,
      })
      if (!validated.ok) {
        throw new WorkspaceValidationError(validated.error, { cause: validated.cause })
      }
      const candidate = validated.data

      return await db.transaction().execute(async (tx) => {
        const member = await tx
          .insertInto('organization_members')
          .values(candidate)
          .onConflict((oc) =>
            oc.columns(['organizationId', 'userId']).doUpdateSet({ role: input.role }),
          )
          .returningAll()
          .executeTakeFirstOrThrow()

        const defaultTeam = await tx
          .selectFrom('teams')
          .select('id')
          .where('organizationId', '=', candidate.organizationId)
          .where('isDefault', '=', true)
          .executeTakeFirst()

        if (defaultTeam) {
          await tx
            .insertInto('team_members')
            .values({
              teamId: defaultTeam.id,
              userId: candidate.userId,
              organizationId: candidate.organizationId,
              role: 'member',
              createdAt: now,
            })
            .onConflict((oc) => oc.columns(['teamId', 'userId']).doNothing())
            .execute()
        }

        return member
      })
    },

    async createPersonalAccount(input: {
      userId: string
      handle: string
      displayName?: string
    }): Promise<CreatedOrganization> {
      assertCloudDialect()
      const userId = input.userId.trim()
      if (!userId) {
        throw new WorkspaceValidationError('userId is required to claim a personal account')
      }
      const existing = await this.getPersonalAccountForUser(userId)
      if (existing) {
        throw new OrganizationConflictError(
          `User already owns a personal account: ${existing.slug}`,
        )
      }
      return await this.createOrganization({
        slug: input.handle,
        name: input.displayName?.trim() || input.handle.trim(),
        kind: 'personal',
        ownerUserId: userId,
      })
    },

    async getPersonalAccountForUser(userId: string): Promise<Organization | null> {
      assertCloudDialect()
      const row = await db
        .selectFrom('organizations')
        .selectAll()
        .where('kind', '=', 'personal')
        .where('ownerUserId', '=', userId.trim())
        .executeTakeFirst()
      return row ?? null
    },

    async getMemberRole(organizationId: string, userId: string): Promise<OrganizationRole | null> {
      assertCloudDialect()
      const row = await db
        .selectFrom('organization_members')
        .select('role')
        .where('organizationId', '=', organizationId.trim())
        .where('userId', '=', userId.trim())
        .executeTakeFirst()
      return row?.role ?? null
    },

    async listMembers(organizationId: string): Promise<OrganizationMember[]> {
      assertCloudDialect()
      return await db
        .selectFrom('organization_members')
        .selectAll()
        .where('organizationId', '=', organizationId)
        .orderBy('createdAt', 'asc')
        .execute()
    },
  }
}
