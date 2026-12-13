import { tryValidate } from 'utils/client'
import { z } from 'zod'
import { WorkspaceValidationError } from '../errors.js'

// Constants -------------------------------------------------------------------
/** Default organization identifier used in local SQLite mode. */
export const LOCAL_ORGANIZATION_ID = 'local'

/** Default actor used for local single-owner SQLite queries. */
export const DEFAULT_ACTOR: ActorContext = {
  organizationId: LOCAL_ORGANIZATION_ID,
  userId: null,
}

/** Zod schema for canonical uppercase workspace keys (`3..16` alphanumeric characters). */
export const workspaceKeySchema = z
  .string()
  .trim()
  .transform((value) => value.toUpperCase())
  .pipe(
    z
      .string()
      .regex(/^[A-Z][A-Z0-9]{2,15}$/, 'Workspace key must be 3-16 uppercase letters or digits'),
  )

/** Zod schema for organization identifiers (`1..64` characters). */
export const organizationIdSchema = z
  .string()
  .trim()
  .min(1, 'Organization ID must be nonempty and at most 64 characters')
  .max(64, 'Organization ID must be nonempty and at most 64 characters')

/** Zod schema for role values on `organization_members`. */
export const organizationRoleSchema = z.enum(['owner', 'admin', 'member'])

/** Zod schema for role values on `team_members`. */
export const teamRoleSchema = z.enum(['lead', 'member'])

/** Zod schema for ISO-8601 UTC timestamps stored as text. */
export const isoTimestampSchema = z.string().min(1)

// Types -----------------------------------------------------------------------
/** Organization and optional user identity scoping every database operation. */
export type ActorContext = {
  organizationId: string
  userId: string | null
}

// API -------------------------------------------------------------------------
/** Normalize and validate a workspace key, throwing `WorkspaceValidationError` on failure. */
export function validateWorkspaceKey(key: string): string {
  const result = tryValidate(workspaceKeySchema, key)
  if (!result.ok) throw new WorkspaceValidationError(result.error, { cause: result.cause })
  return result.data
}

/** Trim and validate an organization ID, throwing `WorkspaceValidationError` on failure. */
export function validateOrganizationId(organizationId: string): string {
  const result = tryValidate(organizationIdSchema, organizationId)
  if (!result.ok) throw new WorkspaceValidationError(result.error, { cause: result.cause })
  return result.data
}
