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

/** Zod schema for optional workspace icon identifier (e.g. `box`, `rocket`, `terminal`). */
export const workspaceIconSchema = z
  .string()
  .trim()
  .min(1, 'Workspace icon must be 1-32 characters')
  .max(32, 'Workspace icon must be 1-32 characters')

/** Zod schema for optional workspace color identifier (e.g. `blue`, `violet`, `emerald`). */
export const workspaceColorSchema = z
  .string()
  .trim()
  .min(1, 'Workspace color must be 1-32 characters')
  .max(32, 'Workspace color must be 1-32 characters')

/** Zod schema for a `workspaces` record (mapped directly via Kysely `CamelCasePlugin`). */
export const workspaceSchema = z.strictObject({
  id: z.string().min(1),
  organizationId: organizationIdSchema,
  key: workspaceKeySchema,
  name: workspaceNameSchema,
  visibility: workspaceVisibilitySchema.default('private'),
  icon: workspaceIconSchema.nullable().default(null),
  color: workspaceColorSchema.nullable().default(null),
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
    /** Normalize and validate an optional workspace icon id (`null` clears it). */
    validateIcon(icon: string | null): string | null {
      if (icon === null) return null
      const result = tryValidate(workspaceIconSchema, icon)
      if (!result.ok) throw new WorkspaceValidationError(result.error, { cause: result.cause })
      return result.data
    },
    /** Normalize and validate an optional workspace color id (`null` clears it). */
    validateColor(color: string | null): string | null {
      if (color === null) return null
      const result = tryValidate(workspaceColorSchema, color)
      if (!result.ok) throw new WorkspaceValidationError(result.error, { cause: result.cause })
      return result.data
    },
  },
})
