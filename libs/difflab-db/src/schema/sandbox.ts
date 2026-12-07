import { defineModel } from 'utils/model'
import { z } from 'zod'
import { isoTimestampSchema, organizationIdSchema } from './common.js'

// Constants -------------------------------------------------------------------
/** Supported user-selectable terminal multiplexer backends. */
export const muxBackendSchema = z.enum(['herdr', 'tmux'])

/** Supported declarative remote sandbox provider kinds. */
export const sandboxProviderKindSchema = z.enum(['gce', 'ssh-pool', 'webhook', 'script'])

/** Lifecycle status of a provisioned or bound remote sandbox host. */
export const sandboxStatusSchema = z.enum([
  'provisioning',
  'bootstrapping',
  'ready',
  'stopped',
  'terminated',
])

/** Lifecycle status of a mux session inside a sandbox. */
export const sandboxSessionStatusSchema = z.enum(['active', 'ended'])

/** Zod schema for `workstation_configs` rows (mapped via Kysely `CamelCasePlugin`). */
export const workstationConfigSchema = z.strictObject({
  id: z.string().min(1),
  organizationId: organizationIdSchema,
  workspaceId: z.string().min(1).nullable().default(null),
  miseToml: z.string(),
  fnoxToml: z.string().nullable().default(null),
  sha256: z.string().min(1),
  updatedByUserId: z.string().min(1).nullable().default(null),
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
})

/** Zod schema for `sandboxes` rows (mapped via Kysely `CamelCasePlugin`). */
export const sandboxSchema = z.strictObject({
  id: z.string().min(1),
  organizationId: organizationIdSchema,
  userId: z.string().min(1).nullable().default(null),
  providerKind: sandboxProviderKindSchema,
  externalId: z.string().min(1),
  instanceName: z.string().min(1),
  status: sandboxStatusSchema,
  sshHost: z.string().nullable().default(null),
  sshPort: z.number().int().positive().default(22),
  sshUser: z.string().min(1).default('openbase'),
  hostPublicKey: z.string().nullable().default(null),
  miseConfigSha256: z.string().nullable().default(null),
  lastActiveAt: isoTimestampSchema.nullable().default(null),
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
})

/** Zod schema for `sandbox_sessions` rows (mapped via Kysely `CamelCasePlugin`). */
export const sandboxSessionSchema = z.strictObject({
  id: z.string().min(1),
  sandboxId: z.string().min(1),
  organizationId: organizationIdSchema,
  workspaceId: z.string().min(1),
  userId: z.string().min(1),
  muxBackend: muxBackendSchema,
  muxSessionName: z.string().min(1),
  flowRunId: z.string().min(1).nullable().default(null),
  status: sandboxSessionStatusSchema,
  createdAt: isoTimestampSchema,
  endedAt: isoTimestampSchema.nullable().default(null),
})

/** Zod schema for `org_vault_secrets` rows (encrypted org secrets; plaintext never stored). */
export const orgVaultSecretSchema = z.strictObject({
  id: z.string().min(1),
  organizationId: organizationIdSchema,
  key: z
    .string()
    .trim()
    .regex(/^[A-Z][A-Z0-9_]{1,63}$/, 'Secret key must be UPPER_SNAKE_CASE'),
  ciphertext: z.string().min(1),
  kmsKeyRef: z.string().nullable().default(null),
  updatedByUserId: z.string().min(1).nullable().default(null),
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
})

// Types -----------------------------------------------------------------------
/** User-selectable multiplexer backend (`herdr` or `tmux`). */
export type MuxBackend = z.infer<typeof muxBackendSchema>

/** Declarative remote sandbox provider kind. */
export type SandboxProviderKind = z.infer<typeof sandboxProviderKindSchema>

/** Remote sandbox lifecycle status. */
export type SandboxStatus = z.infer<typeof sandboxStatusSchema>

/** Sandbox mux session lifecycle status. */
export type SandboxSessionStatus = z.infer<typeof sandboxSessionStatusSchema>

/** Organization (or future workspace) declarative workstation configuration row. */
export type WorkstationConfig = z.infer<typeof workstationConfigSchema>

/** Provisioned or connected remote sandbox host row. */
export type Sandbox = z.infer<typeof sandboxSchema>

/** Active or ended mux session running inside a sandbox. */
export type SandboxSession = z.infer<typeof sandboxSessionSchema>

/** Encrypted organization vault secret row. */
export type OrgVaultSecret = z.infer<typeof orgVaultSecretSchema>

// API -------------------------------------------------------------------------
/** Model definition for `WorkstationConfig` records. */
export const WorkstationConfigModel = defineModel({ schema: workstationConfigSchema })

/** Model definition for `Sandbox` records. */
export const SandboxModel = defineModel({ schema: sandboxSchema })

/** Model definition for `SandboxSession` records. */
export const SandboxSessionModel = defineModel({ schema: sandboxSessionSchema })

/** Model definition for `OrgVaultSecret` records. */
export const OrgVaultSecretModel = defineModel({ schema: orgVaultSecretSchema })
