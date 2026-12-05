import type { Kysely } from 'kysely'
import { WorkspaceValidationError } from '../errors.js'
import {
  DEFAULT_LOCAL_HANDLE,
  LocalProfileModel,
  normalizeLocalHandle,
  type DifflabDatabase,
  type LocalProfile,
  type LocalProfileSource,
} from '../schema/index.js'

// API -------------------------------------------------------------------------
/** Create single-row `local_profile` queries bound to a Kysely database instance. */
export function createLocalProfileQueries(db: Kysely<DifflabDatabase>) {
  return {
    async getLocalProfile(): Promise<LocalProfile | null> {
      const row = await db
        .selectFrom('local_profile')
        .selectAll()
        .where('id', '=', 'default')
        .executeTakeFirst()
      return row ?? null
    },

    async upsertLocalProfile(input: {
      handle: string
      displayName: string
      email?: string | null
      source: LocalProfileSource
    }): Promise<LocalProfile> {
      const validated = LocalProfileModel.validate({
        id: 'default',
        handle: input.handle,
        displayName: input.displayName,
        email: input.email ?? null,
        source: input.source,
        updatedAt: new Date().toISOString(),
      })
      if (!validated.ok) {
        throw new WorkspaceValidationError(validated.error, { cause: validated.cause })
      }
      const candidate = validated.data
      const existing = await db
        .selectFrom('local_profile')
        .select('id')
        .where('id', '=', 'default')
        .executeTakeFirst()
      if (existing) {
        await db
          .updateTable('local_profile')
          .set({
            handle: candidate.handle,
            displayName: candidate.displayName,
            email: candidate.email,
            source: candidate.source,
            updatedAt: candidate.updatedAt,
          })
          .where('id', '=', 'default')
          .execute()
      } else {
        await db.insertInto('local_profile').values(candidate).execute()
      }
      return candidate
    },

    async ensureLocalProfile(gitInfo?: {
      name?: string | null
      email?: string | null
    }): Promise<LocalProfile> {
      const existing = await this.getLocalProfile()
      if (existing) return existing
      const fromName = normalizeLocalHandle(gitInfo?.name)
      const fromEmail = normalizeLocalHandle(gitInfo?.email)
      const handle = fromName ?? fromEmail ?? DEFAULT_LOCAL_HANDLE
      const source: LocalProfileSource = fromName || fromEmail ? 'git' : 'fallback'
      const displayName = gitInfo?.name?.trim() || handle
      return await this.upsertLocalProfile({
        handle,
        displayName,
        email: gitInfo?.email?.trim() || null,
        source,
      })
    },
  }
}
