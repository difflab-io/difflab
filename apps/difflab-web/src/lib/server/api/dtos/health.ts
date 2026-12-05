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
        organizationId: z.string(),
        via: z.enum(['loopback', 'bearer', 'session']),
      })
      .nullable(),
  }),
})

// Types -----------------------------------------------------------------------
export type HealthResponse = z.infer<typeof healthResponseSchema>
