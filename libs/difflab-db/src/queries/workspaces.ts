import { randomUUID } from 'node:crypto'
import type { Kysely } from 'kysely'
import { isUniqueConstraintError } from '../db.js'
import {
  WorkspaceConflictError,
  WorkspaceNotFoundError,
  WorkspaceValidationError,
} from '../errors.js'
import {
  DEFAULT_ACTOR,
  GitRemoteModel,
  validateOrganizationId,
  WorkspaceModel,
  type ActorContext,
  type DifflabDatabase,
  type GitRemote,
  type WorkspaceWithRemotes,
} from '../schema/index.js'

// API -------------------------------------------------------------------------
/** Create workspace CRUD queries bound to a Kysely database instance. */
export function createWorkspaceQueries(db: Kysely<DifflabDatabase>) {
  return {
    async createWorkspace(
      key: string,
      name: string,
      initialOrigins: string[] = [],
      actor: ActorContext = DEFAULT_ACTOR,
    ): Promise<WorkspaceWithRemotes> {
      const organizationId = validateOrganizationId(actor.organizationId)
      const validated = WorkspaceModel.validate({
        id: randomUUID(),
        organizationId,
        key,
        name,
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
  }
}
