import {
  muxBackendSchema,
  sandboxSessionStatusSchema,
  type SandboxSession,
  type WorkstationConfig,
} from 'difflab-db'
import { defineDTO } from 'utils/dto'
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
  needsBootstrap: z.boolean().optional(),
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

/** Serialized sandbox mux session DTO schema. */
export const sandboxSessionDtoSchema = z.strictObject({
  id: z.string().min(1),
  sandboxId: z.string().min(1),
  organizationId: z.string().min(1),
  workspaceId: z.string().min(1),
  userId: z.string().min(1),
  muxBackend: muxBackendSchema,
  muxSessionName: z.string().min(1),
  flowRunId: z.string().nullable(),
  status: sandboxSessionStatusSchema,
  createdAt: z.string(),
  endedAt: z.string().nullable(),
})

/** Response schema for `GET /api/sandboxes/:id/sessions`. */
export const listSandboxSessionsResponseSchema = z.strictObject({
  sessions: z.array(sandboxSessionDtoSchema),
})

/** Response schema for `POST /api/sandboxes/:id/sessions/:sessionId/end`. */
export const endSandboxSessionResponseSchema = z.strictObject({
  session: sandboxSessionDtoSchema,
})

/** Request schema for `PUT /api/organizations/:slug/workstation`. */
export const upsertWorkstationConfigRequestSchema = z.strictObject({
  miseToml: z.string(),
  fnoxToml: z.string().nullable().optional(),
})

/** Serialized workstation config DTO schema. */
export const workstationConfigDtoSchema = z.strictObject({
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

/** Response schema for `GET` / `PUT /api/sandboxes/workstations/:orgSlug`. */
export const workstationConfigResponseSchema = z.strictObject({
  config: workstationConfigDtoSchema.nullable(),
})

// Types -----------------------------------------------------------------------
export type AcquireSandboxRequest = z.infer<typeof acquireSandboxRequestSchema>
export type AcquireSandboxResponse = z.infer<typeof acquireSandboxResponseSchema>
export type UpsertWorkstationConfigRequest = z.infer<typeof upsertWorkstationConfigRequestSchema>
export type ApiWorkstationConfig = z.infer<typeof workstationConfigDtoSchema>
export type ApiSandboxSession = z.infer<typeof sandboxSessionDtoSchema>

// API -------------------------------------------------------------------------
/** Contract mapper between domain `WorkstationConfig` rows and API `ApiWorkstationConfig` payloads. */
export const workstationConfigDTO = defineDTO<WorkstationConfig, typeof workstationConfigDtoSchema>(
  {
    schema: workstationConfigDtoSchema,
    toDTO(config) {
      return {
        id: config.id,
        organizationId: config.organizationId,
        workspaceId: config.workspaceId ?? null,
        miseToml: config.miseToml,
        fnoxToml: config.fnoxToml ?? null,
        sha256: config.sha256,
        updatedByUserId: config.updatedByUserId ?? null,
        createdAt: toIsoString(config.createdAt),
        updatedAt: toIsoString(config.updatedAt),
      }
    },
  },
)

/** Contract mapper between domain `SandboxSession` rows and API `ApiSandboxSession` payloads. */
export const sandboxSessionDTO = defineDTO<SandboxSession, typeof sandboxSessionDtoSchema>({
  schema: sandboxSessionDtoSchema,
  toDTO(session) {
    return {
      id: session.id,
      sandboxId: session.sandboxId,
      organizationId: session.organizationId,
      workspaceId: session.workspaceId,
      userId: session.userId,
      muxBackend: session.muxBackend,
      muxSessionName: session.muxSessionName,
      flowRunId: session.flowRunId ?? null,
      status: session.status,
      createdAt: toIsoString(session.createdAt),
      endedAt: session.endedAt ? toIsoString(session.endedAt) : null,
    }
  },
})

// Helpers ---------------------------------------------------------------------
function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value
}
