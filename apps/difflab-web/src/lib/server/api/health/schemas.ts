import { z } from 'zod'

// Constants -------------------------------------------------------------------
/** Zod schema for `GET /api/health` responses. */
export const healthResponseSchema = z.object({
  ok: z.boolean(),
  mode: z.enum(['local', 'cloud']),
  authProvider: z.enum(['local', 'token', 'oidc']),
  apiVersion: z.string(),
  supportedApiVersions: z.array(z.string()),
  minClientVersion: z.string(),
  latestClientVersion: z.string(),
  auth: z.object({
    authenticated: z.boolean(),
    user: z
      .object({
        id: z.string().nullable(),
        email: z.string().nullable(),
        name: z.string().nullable(),
        workspaceId: z.string(),
        via: z.enum(['loopback', 'bearer', 'session']),
      })
      .nullable(),
  }),
})

/** Zod schema for semantic API error codes. */
export const apiErrorCodeSchema = z.enum([
  'invalid_argument',
  'unauthenticated',
  'not_found',
  'already_exists',
  'upgrade_required',
  'internal',
])

/** Zod schema for standard JSON error responses on `4xx` and `5xx`. */
export const apiErrorResponseSchema = z.object({
  error: z.object({
    code: apiErrorCodeSchema,
    message: z.string(),
    minClientVersion: z.string().optional(),
    supportedApiVersions: z.array(z.string()).optional(),
    latestClientVersion: z.string().optional(),
    upgradeCommand: z.string().optional(),
  }),
})

// Types -----------------------------------------------------------------------
export type ApiErrorCode = z.infer<typeof apiErrorCodeSchema>
export type ApiErrorResponse = z.infer<typeof apiErrorResponseSchema>
