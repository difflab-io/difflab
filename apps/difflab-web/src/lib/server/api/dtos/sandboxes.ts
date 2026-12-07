import { muxBackendSchema } from 'difflab-db'
import { z } from 'zod'

// Constants -------------------------------------------------------------------
/** Request schema for `POST /api/sandboxes/acquire`. */
export const acquireSandboxRequestSchema = z.strictObject({
  orgSlug: z.string().trim().min(1),
  workspaceKey: z.string().trim().min(1),
  clientPublicKey: z.string().trim().min(40),
  muxBackend: muxBackendSchema.optional(),
  flowRunId: z.string().trim().min(1).optional(),
})

/** Response schema for `POST /api/sandboxes/acquire`. */
export const acquireSandboxResponseSchema = z.strictObject({
  sandboxId: z.string().min(1),
  sessionId: z.string().min(1),
  instanceName: z.string().min(1),
  transport: z.strictObject({
    kind: z.literal('ssh'),
    host: z.string().min(1),
    port: z.number().int().positive(),
    user: z.string().min(1),
    hostPublicKey: z.string(),
    signedUserCert: z.string().min(1),
    proxyCommand: z.string().optional(),
  }),
  mux: z.strictObject({
    backend: muxBackendSchema,
    session: z.string().min(1),
    attachCommand: z.string().min(1),
  }),
  status: z.enum(['ready', 'bootstrapping']),
})

/** Response schema for `GET /api/sandboxes/:id/status`. */
export const sandboxStatusResponseSchema = z.strictObject({
  sandboxId: z.string().min(1),
  status: z.string().min(1),
  instanceName: z.string().min(1),
})

/** Response schema for `POST /api/sandboxes/:id/release`. */
export const releaseSandboxResponseSchema = z.strictObject({
  ok: z.literal(true),
})

/** Request schema for `PUT /api/organizations/:slug/workstation`. */
export const upsertWorkstationConfigRequestSchema = z.strictObject({
  miseToml: z.string(),
  fnoxToml: z.string().nullable().optional(),
})

/** Response schema for `GET` / `PUT /api/organizations/:slug/workstation`. */
export const workstationConfigResponseSchema = z.strictObject({
  config: z
    .strictObject({
      id: z.string().min(1),
      organizationId: z.string().min(1),
      workspaceId: z.string().nullable(),
      miseToml: z.string(),
      fnoxToml: z.string().nullable(),
      sha256: z.string().min(1),
      updatedByUserId: z.string().nullable(),
      createdAt: z.string(),
      updatedAt: z.string(),
    })
    .nullable(),
})

// Types -----------------------------------------------------------------------
export type AcquireSandboxRequest = z.infer<typeof acquireSandboxRequestSchema>
export type AcquireSandboxResponse = z.infer<typeof acquireSandboxResponseSchema>
export type UpsertWorkstationConfigRequest = z.infer<typeof upsertWorkstationConfigRequestSchema>
