import { randomUUID } from 'node:crypto'
import type { Kysely } from 'kysely'
import { isUniqueConstraintError } from '../db.js'
import { WorkspaceConflictError, WorkspaceNotFoundError } from '../errors.js'
import {
  DEFAULT_ACTOR,
  GitRemoteModel,
  validateOrganizationId,
  WorkspaceModel,
  type ActorContext,
  type DifflabDatabase,
  type GitRemote,
} from '../schema/index.js'

// API -------------------------------------------------------------------------
/** Create Git remote link queries bound to a Kysely database instance. */
export function createGitRemoteQueries(db: Kysely<DifflabDatabase>) {
  return {
    async linkGitRemoteToWorkspace(
      workspaceKey: string,
      origin: string,
      actor: ActorContext = DEFAULT_ACTOR,
    ): Promise<GitRemote> {
      const organizationId = validateOrganizationId(actor.organizationId)
      const key = WorkspaceModel.validateKey(workspaceKey)
      const { url, slug } = GitRemoteModel.normalizeUrl(origin)

      try {
        return await db.transaction().execute(async (tx) => {
          const workspace = await tx
            .selectFrom('workspaces')
            .select(['id', 'key'])
            .where('organizationId', '=', organizationId)
            .where('key', '=', key)
            .executeTakeFirst()
          if (!workspace) throw new WorkspaceNotFoundError(key)

          const candidate: GitRemote = {
            id: randomUUID(),
            organizationId,
            workspaceId: workspace.id,
            workspaceKey: workspace.key,
            remoteUrl: url,
            slug,
            createdByUserId: actor.userId,
            createdAt: new Date().toISOString(),
          }

          await tx
            .insertInto('git_remotes')
            .values(candidate)
            .onConflict((oc) => oc.columns(['organizationId', 'remoteUrl']).doNothing())
            .execute()

          const existing = await tx
            .selectFrom('git_remotes')
            .selectAll()
            .where('organizationId', '=', organizationId)
            .where('remoteUrl', '=', url)
            .executeTakeFirst()

          if (!existing || existing.workspaceId !== workspace.id) {
            throw new WorkspaceConflictError(
              `Git remote already belongs to another workspace: ${url}`,
            )
          }

          return existing
        })
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          throw new WorkspaceConflictError(`Git remote already exists: ${url}`, { cause: error })
        }
        throw error
      }
    },
  }
}
