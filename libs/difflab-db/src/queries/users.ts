import { randomUUID } from 'node:crypto'
import type { Kysely } from 'kysely'
import { tryValidate } from 'utils/zodx'
import { isUniqueConstraintError, type DatabaseConfig } from '../db.js'
import {
  DifflabDbError,
  OidcUnverifiedEmailLinkError,
  WorkspaceConflictError,
  WorkspaceValidationError,
} from '../errors.js'
import {
  UserModel,
  UserOidcIdentityModel,
  type DifflabDatabase,
  type User,
  type UserOidcIdentity,
} from '../schema/index.js'

// Types -----------------------------------------------------------------------
/** Input for resolving or provisioning a Difflab user from an OIDC `(issuer, sub)` login. */
export type ResolveOidcUserInput = {
  readonly oidcIssuer: string
  readonly oidcSub: string
  readonly email?: string | null
  readonly emailVerified: boolean
  readonly displayName?: string | null
}

// API -------------------------------------------------------------------------
/** Create cloud user and OIDC identity queries bound to a PostgreSQL Kysely instance. */
export function createUserQueries(db: Kysely<DifflabDatabase>, dialect: DatabaseConfig['dialect']) {
  const assertCloudDialect = () => {
    if (dialect !== 'postgres') {
      throw new DifflabDbError('User queries require a PostgreSQL database')
    }
  }

  return {
    async createUser(input: { id?: string; email: string; displayName: string }): Promise<User> {
      assertCloudDialect()
      const validated = UserModel.validate({
        id: input.id ?? randomUUID(),
        email: input.email,
        displayName: input.displayName,
        createdAt: new Date().toISOString(),
      })
      if (!validated.ok) {
        throw new WorkspaceValidationError(validated.error, { cause: validated.cause })
      }
      const user = validated.data
      try {
        await db.insertInto('users').values(user).execute()
        return user
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          throw new WorkspaceConflictError(`User already exists: ${user.email}`, { cause: error })
        }
        throw error
      }
    },

    async upsertUserByEmail(input: {
      id?: string
      email: string
      displayName: string
    }): Promise<User> {
      assertCloudDialect()
      const validated = UserModel.validate({
        id: input.id ?? randomUUID(),
        email: input.email,
        displayName: input.displayName,
        createdAt: new Date().toISOString(),
      })
      if (!validated.ok) {
        throw new WorkspaceValidationError(validated.error, { cause: validated.cause })
      }
      const candidate = validated.data
      return await db
        .insertInto('users')
        .values(candidate)
        .onConflict((oc) => oc.column('email').doUpdateSet({ displayName: candidate.displayName }))
        .returningAll()
        .executeTakeFirstOrThrow()
    },

    async getUserById(id: string): Promise<User | null> {
      assertCloudDialect()
      const row = await db
        .selectFrom('users')
        .selectAll()
        .where('id', '=', id.trim())
        .executeTakeFirst()
      return row ?? null
    },

    async getUserByEmail(email: string): Promise<User | null> {
      assertCloudDialect()
      const normalized = tryValidate(UserModel.schema.shape.email, email)
      if (!normalized.ok) {
        throw new WorkspaceValidationError(normalized.error, { cause: normalized.cause })
      }
      const row = await db
        .selectFrom('users')
        .selectAll()
        .where('email', '=', normalized.data)
        .executeTakeFirst()
      return row ?? null
    },

    /** Look up an OIDC `(issuer, sub)` identity link if present. */
    async getOidcIdentity(oidcIssuer: string, oidcSub: string): Promise<UserOidcIdentity | null> {
      assertCloudDialect()
      const issuer = normalizeIssuer(oidcIssuer)
      const sub = oidcSub.trim()
      if (!issuer || !sub) return null
      const row = await db
        .selectFrom('user_oidc_identities')
        .selectAll()
        .where('oidcIssuer', '=', issuer)
        .where('oidcSub', '=', sub)
        .executeTakeFirst()
      return row ?? null
    },

    /** List all OIDC identity links attached to an internal `users.id`. */
    async listOidcIdentitiesForUser(userId: string): Promise<UserOidcIdentity[]> {
      assertCloudDialect()
      return await db
        .selectFrom('user_oidc_identities')
        .selectAll()
        .where('userId', '=', userId.trim())
        .orderBy('linkedAt', 'asc')
        .execute()
    },

    /**
     * Resolve or provision a Difflab user for an OIDC `(issuer, sub)` login while keeping internal
     * `users.id` UUIDs decoupled from IdP subjects:
     * 1. Resolve `(oidc_issuer, oidc_sub)` first.
     * 2. If unlinked and `email` matches an existing `users` row, re-link ONLY when `emailVerified === true`
     *    (throwing `OidcUnverifiedEmailLinkError` when unverified).
     * 3. Otherwise provision a new `users` row with a freshly generated internal UUID (never adopting IdP `sub`)
     *    and persist the `(oidc_issuer, oidc_sub)` link atomically.
     */
    async resolveOrProvisionOidcUser(input: ResolveOidcUserInput): Promise<User> {
      assertCloudDialect()
      const oidcIssuer = normalizeIssuer(input.oidcIssuer)
      const oidcSub = input.oidcSub.trim()
      if (!oidcIssuer || !oidcSub) {
        throw new WorkspaceValidationError('OIDC issuer and subject are required')
      }

      const normalizedEmailResult = input.email?.trim()
        ? tryValidate(UserModel.schema.shape.email, input.email)
        : null
      if (normalizedEmailResult && !normalizedEmailResult.ok) {
        throw new WorkspaceValidationError(normalizedEmailResult.error, {
          cause: normalizedEmailResult.cause,
        })
      }
      const normalizedEmail = normalizedEmailResult?.data ?? null

      // 1. Resolve existing (oidc_issuer, oidc_sub) link first.
      const existingIdentity = await this.getOidcIdentity(oidcIssuer, oidcSub)
      if (existingIdentity) {
        const linkedUser = await this.getUserById(existingIdentity.userId)
        if (linkedUser) {
          const nextName = input.displayName?.trim()
          if (nextName && nextName !== linkedUser.displayName) {
            return await db
              .updateTable('users')
              .set({ displayName: nextName })
              .where('id', '=', linkedUser.id)
              .returningAll()
              .executeTakeFirstOrThrow()
          }
          return linkedUser
        }
      }

      if (!normalizedEmail) {
        throw new WorkspaceValidationError(
          'OIDC identity is not linked and no valid email address was provided',
        )
      }

      const now = new Date().toISOString()

      // 2. Check existing user by normalized email; require emailVerified === true to re-link.
      const existingByEmail = await this.getUserByEmail(normalizedEmail)
      if (existingByEmail) {
        if (input.emailVerified !== true) {
          throw new OidcUnverifiedEmailLinkError()
        }
        const identity = UserOidcIdentityModel.parse({
          id: randomUUID(),
          userId: existingByEmail.id,
          oidcIssuer,
          oidcSub,
          emailAtLink: existingByEmail.email,
          linkedAt: now,
        })
        await db
          .insertInto('user_oidc_identities')
          .values(identity)
          .onConflict((oc) => oc.columns(['oidcIssuer', 'oidcSub']).doNothing())
          .execute()
        return existingByEmail
      }

      // 3. Provision a brand-new internal UUID user (never adopting IdP sub) + OIDC identity link.
      const newUser = UserModel.parse({
        id: randomUUID(),
        email: normalizedEmail,
        displayName: input.displayName?.trim() || normalizedEmail,
        createdAt: now,
      })
      const newIdentity = UserOidcIdentityModel.parse({
        id: randomUUID(),
        userId: newUser.id,
        oidcIssuer,
        oidcSub,
        emailAtLink: newUser.email,
        linkedAt: now,
      })

      try {
        return await db.transaction().execute(async (tx) => {
          await tx.insertInto('users').values(newUser).execute()
          await tx.insertInto('user_oidc_identities').values(newIdentity).execute()
          return newUser
        })
      } catch (error) {
        if (!isUniqueConstraintError(error)) throw error
        // Handle concurrent login race cleanly without bypassing emailVerified check.
        const racedIdentity = await this.getOidcIdentity(oidcIssuer, oidcSub)
        if (racedIdentity) {
          const racedUser = await this.getUserById(racedIdentity.userId)
          if (racedUser) return racedUser
        }
        const racedByEmail = await this.getUserByEmail(normalizedEmail)
        if (racedByEmail) {
          if (input.emailVerified !== true) {
            throw new OidcUnverifiedEmailLinkError()
          }
          await db
            .insertInto('user_oidc_identities')
            .values({
              ...newIdentity,
              id: randomUUID(),
              userId: racedByEmail.id,
            })
            .onConflict((oc) => oc.columns(['oidcIssuer', 'oidcSub']).doNothing())
            .execute()
          return racedByEmail
        }
        throw error
      }
    },
  }
}

// Helpers ---------------------------------------------------------------------
function normalizeIssuer(raw: string): string {
  return raw.trim().replace(/\/+$/, '')
}
