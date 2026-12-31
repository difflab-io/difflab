import { defineModel } from 'utils/model'
import { z } from 'zod'
import { isoTimestampSchema } from './common.js'
import { organizationSlugSchema } from './organization.js'
import { muxBackendSchema } from './sandbox.js'

// Constants -------------------------------------------------------------------
/** Zod schema for a `users` record (mapped directly via Kysely `CamelCasePlugin`). */
export const userSchema = z.strictObject({
  id: z.string().min(1),
  email: z.string().trim().toLowerCase().email('User email must be valid'),
  displayName: z.string().trim().min(1, 'User display name must be nonempty'),
  username: organizationSlugSchema.nullable().default(null),
  preferredMuxBackend: muxBackendSchema.default('herdr'),
  createdAt: isoTimestampSchema,
})

/** Zod schema for a `user_oidc_identities` link mapping `(oidc_issuer, oidc_sub)` to internal `users.id`. */
export const userOidcIdentitySchema = z.strictObject({
  id: z.string().min(1),
  userId: z.string().min(1),
  oidcIssuer: z.string().trim().min(1, 'OIDC issuer must be nonempty'),
  oidcSub: z.string().trim().min(1, 'OIDC subject must be nonempty'),
  emailAtLink: z.string().trim().toLowerCase().email().nullable().default(null),
  linkedAt: isoTimestampSchema,
})

// Types -----------------------------------------------------------------------
/** Cloud `User` model shared directly between Kysely (`CamelCasePlugin`) and application callers. */
export type User = z.infer<typeof userSchema>

/** Persisted OIDC login link decoupling external `(oidc_issuer, oidc_sub)` from internal `users.id` UUIDs. */
export type UserOidcIdentity = z.infer<typeof userOidcIdentitySchema>

// API -------------------------------------------------------------------------
/** Model definition for `User` records with generic `parse` and `validate`. */
export const UserModel = defineModel({ schema: userSchema })

/** Model definition for `UserOidcIdentity` records with generic `parse` and `validate`. */
export const UserOidcIdentityModel = defineModel({ schema: userOidcIdentitySchema })
