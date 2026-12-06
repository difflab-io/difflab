import { randomUUID } from 'node:crypto'
import type { Kysely } from 'kysely'
import { isUniqueConstraintError, type DatabaseConfig } from '../db.js'
import {
  DifflabDbError,
  OrganizationNotFoundError,
  WorkspaceConflictError,
  WorkspaceNotFoundError,
  WorkspaceTransferForbiddenError,
  WorkspaceValidationError,
} from '../errors.js'
import {
  DEFAULT_ACTOR,
  GitRemoteModel,
  validateOrganizationId,
  WorkspaceModel,
  workspaceVisibilitySchema,
  type ActorContext,
  type DifflabDatabase,
  type GitRemote,
  type Organization,
  type WorkspaceVisibility,
  type WorkspaceWithRemotes,
} from '../schema/index.js'

// Types -----------------------------------------------------------------------
/** Input for transferring a workspace from a source organization to a target organization. */
export type TransferWorkspaceInput = {
  readonly workspaceKey: string
  readonly sourceOrganizationId: string
  readonly targetOrganizationId: string
}

/** Result returned after resolving a workspace by owner handle and workspace key. */
export type WorkspaceByHandleResult = {
  readonly organization: Organization
  readonly workspace: WorkspaceWithRemotes
}

// API -------------------------------------------------------------------------
/** Create workspace CRUD, visibility, lookup, and transfer queries bound to a Kysely database instance. */
export function createWorkspaceQueries(
  db: Kysely<DifflabDatabase>,
  dialect: DatabaseConfig['dialect'] = 'sqlite',
) {
  return {
    async createWorkspace(
      key: string,
      name: string,
      initialOrigins: string[] = [],
      actor: ActorContext = DEFAULT_ACTOR,
      visibility: WorkspaceVisibility = 'private',
    ): Promise<WorkspaceWithRemotes> {
      const organizationId = validateOrganizationId(actor.organizationId)
      const validated = WorkspaceModel.validate({
        id: randomUUID(),
        organizationId,
        key,
        name,
        visibility,
        icon: null,
        color: null,
        createdByUserId: actor.userId,
        createdAt: new Date().toISOString(),
      })
      if (!validated.ok) {
        throw new WorkspaceValidationError(validated.error, { cause: validated.cause })
      }
      const workspace = validated.data
      const normalizedRemotes = initialOrigins.map(GitRemoteModel.normalizeUrl)
      const uniqueUrls = new Set(normalizedRemotes.map((item) => item.url))
      if (uniqueUrls.size !== normalizedRemotes.length) {
        throw new WorkspaceConflictError('Duplicate Git remote URLs')
      }

      try {
        return await db.transaction().execute(async (tx) => {
          await tx.insertInto('workspaces').values(workspace).execute()
          const gitRemotes: GitRemote[] = []
          for (const remote of normalizedRemotes) {
            const record: GitRemote = {
              id: randomUUID(),
              organizationId,
              workspaceId: workspace.id,
              workspaceKey: workspace.key,
              remoteUrl: remote.url,
              slug: remote.slug,
              createdByUserId: actor.userId,
              createdAt: new Date().toISOString(),
            }
            await tx.insertInto('git_remotes').values(record).execute()
            gitRemotes.push(record)
          }
          return { ...workspace, gitRemotes }
        })
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          throw new WorkspaceConflictError(
            `Workspace key or Git remote already exists: ${workspace.key}`,
            { cause: error },
          )
        }
        throw error
      }
    },

    async listWorkspaces(actor: ActorContext = DEFAULT_ACTOR): Promise<WorkspaceWithRemotes[]> {
      const organizationId = validateOrganizationId(actor.organizationId)
      return db.transaction().execute(async (tx) => {
        const workspaces = await tx
          .selectFrom('workspaces')
          .selectAll()
          .where('organizationId', '=', organizationId)
          .orderBy('key', 'asc')
          .execute()

        const remotes = await tx
          .selectFrom('git_remotes')
          .selectAll()
          .where('organizationId', '=', organizationId)
          .orderBy('createdAt', 'asc')
          .orderBy('id', 'asc')
          .execute()

        return workspaces.map((workspace) => ({
          ...workspace,
          gitRemotes: remotes.filter((remote) => remote.workspaceId === workspace.id),
        }))
      })
    },

    async getWorkspaceById(
      key: string,
      actor: ActorContext = DEFAULT_ACTOR,
    ): Promise<WorkspaceWithRemotes> {
      const organizationId = validateOrganizationId(actor.organizationId)
      const workspaceKey = WorkspaceModel.validateKey(key)
      return db.transaction().execute(async (tx) => {
        const workspace = await tx
          .selectFrom('workspaces')
          .selectAll()
          .where('organizationId', '=', organizationId)
          .where('key', '=', workspaceKey)
          .executeTakeFirst()
        if (!workspace) throw new WorkspaceNotFoundError(workspaceKey)

        const gitRemotes = await tx
          .selectFrom('git_remotes')
          .selectAll()
          .where('organizationId', '=', organizationId)
          .where('workspaceId', '=', workspace.id)
          .orderBy('createdAt', 'asc')
          .orderBy('id', 'asc')
          .execute()

        return { ...workspace, gitRemotes }
      })
    },

    async updateWorkspace(
      key: string,
      patch: {
        name?: string
        visibility?: WorkspaceVisibility
        icon?: string | null
        color?: string | null
      },
      actor: ActorContext = DEFAULT_ACTOR,
    ): Promise<WorkspaceWithRemotes> {
      const organizationId = validateOrganizationId(actor.organizationId)
      const workspaceKey = WorkspaceModel.validateKey(key)
      const updates: {
        name?: string
        visibility?: WorkspaceVisibility
        icon?: string | null
        color?: string | null
      } = {}
      if (patch.name !== undefined) {
        updates.name = WorkspaceModel.validateName(patch.name)
      }
      if (patch.visibility !== undefined) {
        const parsed = workspaceVisibilitySchema.safeParse(patch.visibility)
        if (!parsed.success) {
          throw new WorkspaceValidationError('Visibility must be private or public')
        }
        updates.visibility = parsed.data
      }
      if (patch.icon !== undefined) {
        updates.icon = WorkspaceModel.validateIcon(patch.icon)
      }
      if (patch.color !== undefined) {
        updates.color = WorkspaceModel.validateColor(patch.color)
      }
      if (Object.keys(updates).length === 0) {
        return await this.getWorkspaceById(workspaceKey, actor)
      }

      return db.transaction().execute(async (tx) => {
        const existing = await tx
          .selectFrom('workspaces')
          .selectAll()
          .where('organizationId', '=', organizationId)
          .where('key', '=', workspaceKey)
          .executeTakeFirst()
        if (!existing) throw new WorkspaceNotFoundError(workspaceKey)

        await tx
          .updateTable('workspaces')
          .set(updates)
          .where('id', '=', existing.id)
          .where('organizationId', '=', organizationId)
          .execute()

        const gitRemotes = await tx
          .selectFrom('git_remotes')
          .selectAll()
          .where('organizationId', '=', organizationId)
          .where('workspaceId', '=', existing.id)
          .orderBy('createdAt', 'asc')
          .orderBy('id', 'asc')
          .execute()

        return {
          ...existing,
          ...updates,
          gitRemotes,
        }
      })
    },

    async getWorkspaceByHandle(
      handle: string,
      key: string,
    ): Promise<WorkspaceByHandleResult | null> {
      if (dialect !== 'postgres') {
        throw new DifflabDbError('Namespace handle lookup requires a PostgreSQL database')
      }
      const normalizedHandle = handle.trim().toLowerCase()
      const workspaceKey = WorkspaceModel.validateKey(key)
      return db.transaction().execute(async (tx) => {
        const organization = await tx
          .selectFrom('organizations')
          .selectAll()
          .where('slug', '=', normalizedHandle)
          .executeTakeFirst()
        if (!organization) return null

        const workspace = await tx
          .selectFrom('workspaces')
          .selectAll()
          .where('organizationId', '=', organization.id)
          .where('key', '=', workspaceKey)
          .executeTakeFirst()
        if (!workspace) return null

        const gitRemotes = await tx
          .selectFrom('git_remotes')
          .selectAll()
          .where('organizationId', '=', organization.id)
          .where('workspaceId', '=', workspace.id)
          .orderBy('createdAt', 'asc')
          .orderBy('id', 'asc')
          .execute()

        return {
          organization,
          workspace: { ...workspace, gitRemotes },
        }
      })
    },

    async transferWorkspace(input: TransferWorkspaceInput): Promise<WorkspaceWithRemotes> {
      if (dialect !== 'postgres') {
        throw new DifflabDbError('Workspace transfer requires a PostgreSQL database')
      }
      const sourceOrgId = validateOrganizationId(input.sourceOrganizationId)
      const targetOrgId = validateOrganizationId(input.targetOrganizationId)
      const workspaceKey = WorkspaceModel.validateKey(input.workspaceKey)
      if (sourceOrgId === targetOrgId) {
        throw new WorkspaceConflictError('Source and target organizations must be different')
      }

      try {
        return await db.transaction().execute(async (tx) => {
          const sourceOrg = await tx
            .selectFrom('organizations')
            .selectAll()
            .where('id', '=', sourceOrgId)
            .executeTakeFirst()
          if (!sourceOrg) throw new OrganizationNotFoundError(sourceOrgId)

          const targetOrg = await tx
            .selectFrom('organizations')
            .selectAll()
            .where('id', '=', targetOrgId)
            .executeTakeFirst()
          if (!targetOrg) throw new OrganizationNotFoundError(targetOrgId)

          if (targetOrg.kind === 'personal') {
            throw new WorkspaceTransferForbiddenError(
              'Transferring a workspace into a personal account is forbidden',
            )
          }

          const workspace = await tx
            .selectFrom('workspaces')
            .selectAll()
            .where('organizationId', '=', sourceOrgId)
            .where('key', '=', workspaceKey)
            .executeTakeFirst()
          if (!workspace) throw new WorkspaceNotFoundError(workspaceKey)

          const keyConflict = await tx
            .selectFrom('workspaces')
            .select('id')
            .where('organizationId', '=', targetOrgId)
            .where('key', '=', workspaceKey)
            .executeTakeFirst()
          if (keyConflict) {
            throw new WorkspaceConflictError(
              `Target organization already contains workspace key: ${workspaceKey}`,
            )
          }

          const gitRemotes = await tx
            .selectFrom('git_remotes')
            .selectAll()
            .where('organizationId', '=', sourceOrgId)
            .where('workspaceId', '=', workspace.id)
            .orderBy('createdAt', 'asc')
            .orderBy('id', 'asc')
            .execute()

          if (gitRemotes.length > 0) {
            const urls = gitRemotes.map((remote) => remote.remoteUrl)
            const remoteConflict = await tx
              .selectFrom('git_remotes')
              .select('remoteUrl')
              .where('organizationId', '=', targetOrgId)
              .where('remoteUrl', 'in', urls)
              .executeTakeFirst()
            if (remoteConflict) {
              throw new WorkspaceConflictError(
                `Target organization already links Git remote: ${remoteConflict.remoteUrl}`,
              )
            }
          }

          await tx
            .updateTable('workspaces')
            .set({ organizationId: targetOrgId })
            .where('id', '=', workspace.id)
            .where('organizationId', '=', sourceOrgId)
            .execute()

          if (gitRemotes.length > 0) {
            await tx
              .updateTable('git_remotes')
              .set({ organizationId: targetOrgId })
              .where('workspaceId', '=', workspace.id)
              .where('organizationId', '=', sourceOrgId)
              .execute()
          }

          await tx
            .updateTable('artifacts')
            .set({ organizationId: targetOrgId })
            .where('workspaceId', '=', workspace.id)
            .where('organizationId', '=', sourceOrgId)
            .execute()

          return {
            ...workspace,
            organizationId: targetOrgId,
            gitRemotes: gitRemotes.map((remote) => ({
              ...remote,
              organizationId: targetOrgId,
            })),
          }
        })
      } catch (error) {
        if (
          error instanceof DifflabDbError ||
          error instanceof WorkspaceTransferForbiddenError ||
          error instanceof WorkspaceNotFoundError ||
          error instanceof WorkspaceConflictError ||
          error instanceof OrganizationNotFoundError
        ) {
          throw error
        }
        if (isUniqueConstraintError(error)) {
          throw new WorkspaceConflictError(
            `Target organization has a conflicting workspace or Git remote: ${workspaceKey}`,
            { cause: error },
          )
        }
        throw error
      }
    },
  }
}
