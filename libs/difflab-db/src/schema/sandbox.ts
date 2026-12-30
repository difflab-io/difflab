import { defineModel } from 'utils/model'
import { z } from 'zod'
import { isoTimestampSchema, organizationIdSchema } from './common.js'

// Constants -------------------------------------------------------------------
/** Supported user-selectable terminal multiplexer backends. */
export const muxBackendSchema = z.enum(['herdr', 'tmux'])

/** Supported sandbox provider/runtime kinds (local workstations, Kubernetes drivers, and legacy row compatibility). */
export const sandboxProviderKindSchema = z.enum([
  'local',
  'k8s-job',
  'agent-sandbox',
  'gce',
  'ssh-pool',
  'webhook',
  'script',
])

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
  harnessConfigJson: z.string().nullable().default(null),
  runnerPolicyJson: z.string().nullable().default(null),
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

// API -------------------------------------------------------------------------
/** Model definition for `WorkstationConfig` records. */
export const WorkstationConfigModel = defineModel({ schema: workstationConfigSchema })

/** Model definition for `Sandbox` records. */
export const SandboxModel = defineModel({ schema: sandboxSchema })

/** Model definition for `SandboxSession` records. */
export const SandboxSessionModel = defineModel({ schema: sandboxSessionSchema })
