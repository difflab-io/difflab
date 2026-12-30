import { OrganizationNotFoundError, TeamNotFoundError, type Organization } from 'difflab-db'
import { createAppLogger, type ILogLayer } from 'utils/logx'
import type { AuthenticatedSession } from '../../auth/index.js'
import { getWebRuntime } from '../../runtime.js'
import {
  organizationDTO,
  teamDTO,
  teamMemberDTO,
  type ApiOrganization,
  type ApiTeam,
  type ApiTeamMember,
  type CreateOrganizationRequest,
  type CreatePersonalAccountRequest,
  type CreateTeamRequest,
  type UpsertTeamMemberRequest,
} from '../dtos/organizations.js'

// Types -----------------------------------------------------------------------
/** Injectable configuration for `OrganizationService`. */
export type OrganizationServiceOptions = {
  logger?: ILogLayer
}

// API -------------------------------------------------------------------------
/** Domain service for cloud organization and team operations. */
export class OrganizationService {
  private readonly logger: ILogLayer

  constructor(options: OrganizationServiceOptions = {}) {
    this.logger = options.logger ?? createAppLogger(['difflab', 'web', 'api', 'organizations'])
  }

  async list(session: AuthenticatedSession): Promise<ApiOrganization[]> {
    const db = await getWebRuntime().getDb()
    if (!session.userId) return []
    const orgs = await db.organizations.listOrganizationsForUser(session.userId)
    return orgs.map(organizationDTO.toDTO)
  }

  async create(
    session: AuthenticatedSession,
    input: CreateOrganizationRequest,
  ): Promise<{ organization: ApiOrganization; defaultTeam: ApiTeam }> {
    const db = await getWebRuntime().getDb()
    let ownerUserId = session.userId
    if (session.email) {
      const user = await db.users.upsertUserByEmail({
        id: session.userId ?? undefined,
        email: session.email,
        displayName: session.name?.trim() || session.email,
      })
      ownerUserId = user.id
    }
    const created = await db.organizations.createOrganization({
      slug: input.slug,
      name: input.name,
      ownerUserId,
    })
    this.logger
      .withMetadata({ organization_slug: created.organization.slug, owner: ownerUserId })
      .debug('api.organizations.created')
    return {
      organization: organizationDTO.toDTO(created.organization),
      defaultTeam: teamDTO.toDTO(created.defaultTeam),
    }
  }

  async createPersonalAccount(
    session: AuthenticatedSession,
    input: CreatePersonalAccountRequest,
  ): Promise<{ organization: ApiOrganization; defaultTeam: ApiTeam }> {
    const db = await getWebRuntime().getDb()
    let userId = session.userId
    if (session.email) {
      const user = await db.users.upsertUserByEmail({
        id: session.userId ?? undefined,
        email: session.email,
        displayName: input.displayName?.trim() || session.name?.trim() || session.email,
      })
      userId = user.id
    }
    if (!userId) {
      throw new OrganizationNotFoundError('Authenticated user identity is required')
    }
    const created = await db.organizations.createPersonalAccount({
      userId,
      handle: input.handle,
      displayName: input.displayName ?? session.name ?? input.handle,
    })
    this.logger
      .withMetadata({ personal_handle: created.organization.slug, owner: userId })
      .debug('api.personal_account.created')
    return {
      organization: organizationDTO.toDTO(created.organization),
      defaultTeam: teamDTO.toDTO(created.defaultTeam),
    }
  }

  async getBySlug(session: AuthenticatedSession, slug: string): Promise<ApiOrganization> {
    const org = await this.requireAccessibleOrganization(session, slug)
    return organizationDTO.toDTO(org)
  }

  async listTeams(session: AuthenticatedSession, orgSlug: string): Promise<ApiTeam[]> {
    const db = await getWebRuntime().getDb()
    const org = await this.requireAccessibleOrganization(session, orgSlug)
    const teams = await db.teams.listTeams(org.id)
    return teams.map(teamDTO.toDTO)
  }

  async createTeam(
    session: AuthenticatedSession,
    orgSlug: string,
    input: CreateTeamRequest,
  ): Promise<ApiTeam> {
    const db = await getWebRuntime().getDb()
    const org = await this.requireAccessibleOrganization(session, orgSlug)
    const team = await db.teams.createTeam({
      organizationId: org.id,
      slug: input.slug,
      name: input.name,
    })
    this.logger
      .withMetadata({ organization_slug: org.slug, team_slug: team.slug })
      .debug('api.teams.created')
    return teamDTO.toDTO(team)
  }

  async upsertTeamMember(
    session: AuthenticatedSession,
    orgSlug: string,
    teamSlug: string,
    input: UpsertTeamMemberRequest,
  ): Promise<ApiTeamMember> {
    const db = await getWebRuntime().getDb()
    const org = await this.requireAccessibleOrganization(session, orgSlug)
    const team = await db.teams.getTeamBySlug(org.id, teamSlug)
    if (!team) throw new TeamNotFoundError(teamSlug)
    const existingOrgRole = await db.organizations.getMemberRole(org.id, input.userId)
    if (!existingOrgRole) {
      await db.organizations.upsertMember({
        organizationId: org.id,
        userId: input.userId,
        role: 'member',
      })
    }
    const member = await db.teams.upsertTeamMember({
      teamId: team.id,
      userId: input.userId,
      organizationId: org.id,
      role: input.role,
    })
    return teamMemberDTO.toDTO(member)
  }

  private async requireAccessibleOrganization(
    session: AuthenticatedSession,
    orgSlug: string,
  ): Promise<Organization> {
    const db = await getWebRuntime().getDb()
    const org = await db.organizations.getOrganizationBySlug(orgSlug)
    if (!org) throw new OrganizationNotFoundError(orgSlug)
    if (session.userId) {
      const members = await db.organizations.listMembers(org.id)
      const isMember = members.some((member) => member.userId === session.userId)
      if (!isMember) throw new OrganizationNotFoundError(orgSlug)
      return org
    }
    if (
      session.via === 'bearer' &&
      session.organizationId !== org.id &&
      session.organizationId !== org.slug
    ) {
      throw new OrganizationNotFoundError(orgSlug)
    }
    return org
  }
}
