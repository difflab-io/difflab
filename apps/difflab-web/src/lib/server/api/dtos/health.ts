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

/** Zod schema for `GET /api/healthz` Kubernetes liveness probe responses. */
export const livenessResponseSchema = z.object({
  ok: z.literal(true),
  status: z.literal('alive'),
  mode: z.enum(['local', 'cloud']),
})

/** Zod schema for `GET /api/readyz` Kubernetes readiness probe responses. */
export const readinessResponseSchema = z.object({
  ok: z.boolean(),
  status: z.enum(['ready', 'draining', 'not_ready']),
  mode: z.enum(['local', 'cloud']),
  checks: z.object({
    database: z.enum(['ok', 'draining', 'error']),
    schema: z.enum(['ok', 'draining', 'error']),
  }),
  error: z.string().optional(),
})

// Types -----------------------------------------------------------------------
export type HealthResponse = z.infer<typeof healthResponseSchema>
export type LivenessResponse = z.infer<typeof livenessResponseSchema>
export type ReadinessResponse = z.infer<typeof readinessResponseSchema>
