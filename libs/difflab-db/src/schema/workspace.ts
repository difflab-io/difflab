import { defineModel } from 'utils/model'
import { tryValidate } from 'utils/zodx'
import { z } from 'zod'
import { WorkspaceValidationError } from '../errors.js'
import {
  isoTimestampSchema,
  organizationIdSchema,
  validateWorkspaceKey,
  workspaceKeySchema,
} from './common.js'
import type { GitRemote } from './git-remote.js'

// Constants -------------------------------------------------------------------
const workspaceNameSchema = z
  .string()
  .trim()
  .min(1, 'Workspace name must be nonempty and at most 100 characters')
  .max(100, 'Workspace name must be nonempty and at most 100 characters')

/** Zod schema for workspace visibility (`private` or `public`). */
export const workspaceVisibilitySchema = z.enum(['private', 'public'])

/** Zod schema for a `workspaces` record (mapped directly via Kysely `CamelCasePlugin`). */
export const workspaceSchema = z.strictObject({
  id: z.string().min(1),
  organizationId: organizationIdSchema,
  key: workspaceKeySchema,
  name: workspaceNameSchema,
  visibility: workspaceVisibilitySchema.default('private'),
  createdByUserId: z.string().min(1).nullable(),
  createdAt: isoTimestampSchema,
})

// Types -----------------------------------------------------------------------
/** Visibility setting for a workspace (`private` or `public`). */
export type WorkspaceVisibility = z.infer<typeof workspaceVisibilitySchema>

/** Persisted `Workspace` table model shared directly between Kysely and application callers. */
export type Workspace = z.infer<typeof workspaceSchema>

/** `Workspace` model hydrated with its linked `gitRemotes`. */
export type WorkspaceWithRemotes = Workspace & { gitRemotes: GitRemote[] }

// API -------------------------------------------------------------------------
/** Model definition for `Workspace` records and key/name validation. */
export const WorkspaceModel = defineModel({
  schema: workspaceSchema,
  methods: {
    /** Normalize and validate a workspace key. */
    validateKey: validateWorkspaceKey,
    /** Trim and validate a workspace display name (`1..100` chars). */
    validateName(name: string): string {
      const result = tryValidate(workspaceNameSchema, name)
      if (!result.ok) throw new WorkspaceValidationError(result.error, { cause: result.cause })
      return result.data
    },
  },
})
