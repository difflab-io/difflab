import { randomUUID } from 'node:crypto'
import type { Kysely } from 'kysely'
import type { DatabaseConfig } from '../db.js'
import { DifflabDbError } from '../errors.js'
import type {
  BotPrincipal,
  ExternalIdentityProvider,
  UserExternalIdentity,
} from '../schema/attribution.js'
import type { DifflabDatabase } from '../schema/index.js'

// Constants -------------------------------------------------------------------
const DEFAULT_BOT_SLUG = 'difflab-io'
const DEFAULT_BOT_DISPLAY_NAME = 'Difflab Bot'

// Types -----------------------------------------------------------------------
/** Input for linking an external GitHub/GitLab/Linear/Jira identity to a Difflab user. */
export type LinkExternalIdentityInput = {
  userId: string
  provider: ExternalIdentityProvider
  externalUserId: string
  externalHandle: string
  verifiedEmail?: string | null
}

/** Input for resolving an external author to an organization member. */
export type ResolveExternalAuthorInput = {
  organizationId: string
  provider: ExternalIdentityProvider
  externalUserId?: string | null
  externalHandle?: string | null
  verifiedEmail?: string | null
}

// API -------------------------------------------------------------------------
/** Create cloud-only queries for `bot_principals` and `user_external_identities`. */
export function createAttributionQueries(
  db: Kysely<DifflabDatabase>,
  dialect: DatabaseConfig['dialect'],
) {
  function requirePostgres(operation: string): void {
    if (dialect !== 'postgres') {
      throw new DifflabDbError(`${operation} is only available in cloud PostgreSQL mode`)
    }
  }

  return {
    /** Return or provision the default system `difflab-io` bot principal for an organization. */
    async ensureDefaultBot(organizationId: string): Promise<BotPrincipal> {
      requirePostgres('attribution.ensureDefaultBot')
      const existing = await db
        .selectFrom('bot_principals')
        .selectAll()
        .where('organizationId', '=', organizationId)
        .where('slug', '=', DEFAULT_BOT_SLUG)
        .executeTakeFirst()
      if (existing) return existing

      const now = new Date().toISOString()
      const inserted = await db
        .insertInto('bot_principals')
        .values({
          id: `bot_${organizationId}`,
          organizationId,
          teamId: null,
          slug: DEFAULT_BOT_SLUG,
          displayName: DEFAULT_BOT_DISPLAY_NAME,
          kind: 'system_bot',
          status: 'active',
          createdAt: now,
        })
        .onConflict((oc) => oc.columns(['organizationId', 'slug']).doNothing())
        .returningAll()
        .executeTakeFirst()

      if (inserted) return inserted
      return await db
        .selectFrom('bot_principals')
        .selectAll()
        .where('organizationId', '=', organizationId)
        .where('slug', '=', DEFAULT_BOT_SLUG)
        .executeTakeFirstOrThrow()
    },

    /** List all active bot principals configured for an organization (used for webhook bot-echo suppression). */
    async listActiveBotPrincipals(organizationId: string): Promise<BotPrincipal[]> {
      return await db
        .selectFrom('bot_principals')
        .selectAll()
        .where('organizationId', '=', organizationId)
        .where('status', '=', 'active')
        .execute()
    },

    /** Link an external provider identity to a Difflab user and retroactively backfill matching `flow_runs`. */
    async linkExternalIdentity(
      input: LinkExternalIdentityInput,
      organizationId?: string,
    ): Promise<UserExternalIdentity> {
      requirePostgres('attribution.linkExternalIdentity')
      const now = new Date().toISOString()
      const normalizedEmail = input.verifiedEmail?.trim().toLowerCase() ?? null

      const existing = await db
        .selectFrom('user_external_identities')
        .selectAll()
        .where('provider', '=', input.provider)
        .where('externalUserId', '=', input.externalUserId)
        .executeTakeFirst()

      let identity: UserExternalIdentity
      if (existing) {
        identity = await db
          .updateTable('user_external_identities')
          .set({
            userId: input.userId,
            externalHandle: input.externalHandle,
            verifiedEmail: normalizedEmail,
          })
          .where('id', '=', existing.id)
          .returningAll()
          .executeTakeFirstOrThrow()
      } else {
        identity = await db
          .insertInto('user_external_identities')
          .values({
            id: randomUUID(),
            userId: input.userId,
            provider: input.provider,
            externalUserId: input.externalUserId,
            externalHandle: input.externalHandle,
            verifiedEmail: normalizedEmail,
            linkedAt: now,
          })
          .returningAll()
          .executeTakeFirstOrThrow()
      }

      if (organizationId) {
        const externalRef = `${input.provider}:${input.externalHandle}`
        await db
          .updateTable('flow_runs')
          .set({
            ownerType: 'user',
            ownerUserId: input.userId,
            ownerTeamId: null,
            attributedUserId: input.userId,
          })
          .where('organizationId', '=', organizationId)
          .where('attributedUserId', 'is', null)
          .where('externalAuthorRef', '=', externalRef)
          .execute()
      }

      return identity
    },

    /** Resolve an external author by provider ID or verified org-member email; never by handle alone. */
    async resolveExternalAuthor(
      input: ResolveExternalAuthorInput,
    ): Promise<{ userId: string | null; externalAuthorRef: string | null }> {
      requirePostgres('attribution.resolveExternalAuthor')
      const externalRef = input.externalHandle ? `${input.provider}:${input.externalHandle}` : null

      if (input.externalUserId) {
        const linked = await db
          .selectFrom('user_external_identities')
          .select('userId')
          .where('provider', '=', input.provider)
          .where('externalUserId', '=', input.externalUserId)
          .executeTakeFirst()
        if (linked) {
          return { userId: linked.userId, externalAuthorRef: externalRef }
        }
      }

      const email = input.verifiedEmail?.trim().toLowerCase()
      if (email) {
        const orgMember = await db
          .selectFrom('users')
          .innerJoin('organization_members', 'organization_members.userId', 'users.id')
          .select('users.id')
          .where('organization_members.organizationId', '=', input.organizationId)
          .where('users.email', '=', email)
          .executeTakeFirst()

        if (orgMember) {
          if (input.externalUserId && input.externalHandle) {
            await this.linkExternalIdentity({
              userId: orgMember.id,
              provider: input.provider,
              externalUserId: input.externalUserId,
              externalHandle: input.externalHandle,
              verifiedEmail: email,
            })
          }
          return { userId: orgMember.id, externalAuthorRef: externalRef }
        }
      }

      return { userId: null, externalAuthorRef: externalRef }
    },
  }
}
