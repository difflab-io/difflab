import { createHash, randomUUID } from 'node:crypto'
import type { Kysely } from 'kysely'
import type { DatabaseConfig } from '../db.js'
import { DifflabDbError } from '../errors.js'
import {
  muxBackendSchema,
  SandboxModel,
  SandboxSessionModel,
  validateOrganizationId,
  WorkstationConfigModel,
  type DifflabDatabase,
  type MuxBackend,
  type Sandbox,
  type SandboxProviderKind,
  type SandboxSession,
  type SandboxStatus,
  type WorkstationConfig,
} from '../schema/index.js'

// Types -----------------------------------------------------------------------
/** Input for saving an organization (or future workspace) `mise.toml` and optional `fnox.toml`. */
export type UpsertWorkstationConfigInput = {
  readonly organizationId: string
  readonly workspaceId?: string | null
  readonly miseToml: string
  readonly fnoxToml?: string | null
  readonly harnessConfigJson?: string | null
  readonly runnerPolicyJson?: string | null
  readonly updatedByUserId?: string | null
}

/** Input for creating or updating a persistent user-scoped sandbox record. */
export type UpsertSandboxInput = {
  readonly id?: string
  readonly organizationId: string
  readonly userId: string | null
  readonly providerKind: SandboxProviderKind
  readonly externalId: string
  readonly instanceName: string
  readonly status: SandboxStatus
  readonly sshHost: string | null
  readonly sshPort?: number
  readonly sshUser?: string
  readonly hostPublicKey: string | null
  readonly miseConfigSha256?: string | null
  readonly lastActiveAt?: string | null
}

/** Input for recording a mux session launched inside a sandbox. */
export type CreateSandboxSessionInput = {
  readonly sandboxId: string
  readonly organizationId: string
  readonly workspaceId: string
  readonly userId: string
  readonly muxBackend: MuxBackend
  readonly muxSessionName: string
  readonly flowRunId?: string | null
}

// API -------------------------------------------------------------------------
/** Create cloud PostgreSQL sandbox, workstation config, and mux session queries. */
export function createSandboxQueries(
  db: Kysely<DifflabDatabase>,
  dialect: DatabaseConfig['dialect'],
) {
  const assertCloudDialect = () => {
    if (dialect !== 'postgres') {
      throw new DifflabDbError('Sandbox queries require a PostgreSQL database')
    }
  }

  return {
    async getWorkstationConfig(
      organizationId: string,
      workspaceId: string | null = null,
    ): Promise<WorkstationConfig | null> {
      assertCloudDialect()
      const orgId = validateOrganizationId(organizationId)
      let q = db.selectFrom('workstation_configs').selectAll().where('organizationId', '=', orgId)
      q =
        workspaceId === null
          ? q.where('workspaceId', 'is', null)
          : q.where('workspaceId', '=', workspaceId)
      const row = await q.executeTakeFirst()
      return row ? WorkstationConfigModel.parse(row) : null
    },

    async upsertWorkstationConfig(input: UpsertWorkstationConfigInput): Promise<WorkstationConfig> {
      assertCloudDialect()
      const orgId = validateOrganizationId(input.organizationId)
      const workspaceId = input.workspaceId ?? null
      const fnoxToml = input.fnoxToml ?? null
      const harnessConfigJson = input.harnessConfigJson ?? null
      const runnerPolicyJson = input.runnerPolicyJson ?? null
      const sha256 = hashWorkstationConfig(input.miseToml, fnoxToml)
      const now = new Date().toISOString()

      const existing = await this.getWorkstationConfig(orgId, workspaceId)
      if (existing) {
        const updated = await db
          .updateTable('workstation_configs')
          .set({
            miseToml: input.miseToml,
            fnoxToml,
            harnessConfigJson:
              input.harnessConfigJson !== undefined
                ? harnessConfigJson
                : existing.harnessConfigJson,
            runnerPolicyJson:
              input.runnerPolicyJson !== undefined ? runnerPolicyJson : existing.runnerPolicyJson,
            sha256,
            updatedByUserId: input.updatedByUserId ?? null,
            updatedAt: now,
          })
          .where('id', '=', existing.id)
          .returningAll()
          .executeTakeFirstOrThrow()
        return WorkstationConfigModel.parse(updated)
      }

      const row = WorkstationConfigModel.parse({
        id: randomUUID(),
        organizationId: orgId,
        workspaceId,
        miseToml: input.miseToml,
        fnoxToml,
        harnessConfigJson,
        runnerPolicyJson,
        sha256,
        updatedByUserId: input.updatedByUserId ?? null,
        createdAt: now,
        updatedAt: now,
      })
      await db.insertInto('workstation_configs').values(row).execute()
      return row
    },

    async findOrgSandbox(organizationId: string): Promise<Sandbox | null> {
      assertCloudDialect()
      const orgId = validateOrganizationId(organizationId)
      const row = await db
        .selectFrom('sandboxes')
        .selectAll()
        .where('organizationId', '=', orgId)
        .where('status', '!=', 'terminated')
        .executeTakeFirst()
      return row ? SandboxModel.parse(row) : null
    },

    async listActiveSandboxes(organizationId: string): Promise<Sandbox[]> {
      if (dialect !== 'postgres') return []
      const orgId = validateOrganizationId(organizationId)
      const rows = await db
        .selectFrom('sandboxes')
        .selectAll()
        .where('organizationId', '=', orgId)
        .where('status', 'not in', ['stopped', 'terminated'])
        .orderBy('updatedAt', 'desc')
        .execute()
      return rows.map((row) => SandboxModel.parse(row))
    },

    async listActiveSessions(organizationId: string): Promise<SandboxSession[]> {
      if (dialect !== 'postgres') return []
      const orgId = validateOrganizationId(organizationId)
      const rows = await db
        .selectFrom('sandbox_sessions')
        .selectAll()
        .where('organizationId', '=', orgId)
        .where('status', '=', 'active')
        .orderBy('createdAt', 'desc')
        .execute()
      return rows.map((row) => SandboxSessionModel.parse(row))
    },

    async findUserSandbox(organizationId: string, userId: string): Promise<Sandbox | null> {
      assertCloudDialect()
      const orgId = validateOrganizationId(organizationId)
      const row = await db
        .selectFrom('sandboxes')
        .selectAll()
        .where('organizationId', '=', orgId)
        .where('userId', '=', userId)
        .where('status', '!=', 'terminated')
        .executeTakeFirst()
      return row ? SandboxModel.parse(row) : null
    },

    async getSandboxById(sandboxId: string): Promise<Sandbox | null> {
      assertCloudDialect()
      const row = await db
        .selectFrom('sandboxes')
        .selectAll()
        .where('id', '=', sandboxId)
        .executeTakeFirst()
      return row ? SandboxModel.parse(row) : null
    },

    async upsertSandbox(input: UpsertSandboxInput): Promise<Sandbox> {
      assertCloudDialect()
      const orgId = validateOrganizationId(input.organizationId)
      const now = new Date().toISOString()
      const existing =
        input.id !== undefined
          ? await this.getSandboxById(input.id)
          : input.userId !== null
            ? await this.findUserSandbox(orgId, input.userId)
            : await this.findOrgSandbox(orgId)

      if (existing) {
        const updated = await db
          .updateTable('sandboxes')
          .set({
            providerKind: input.providerKind,
            externalId: input.externalId,
            instanceName: input.instanceName,
            status: input.status,
            sshHost: input.sshHost,
            sshPort: input.sshPort ?? existing.sshPort,
            sshUser: input.sshUser ?? existing.sshUser,
            hostPublicKey: input.hostPublicKey,
            miseConfigSha256: input.miseConfigSha256 ?? existing.miseConfigSha256,
            lastActiveAt: input.lastActiveAt ?? now,
            updatedAt: now,
          })
          .where('id', '=', existing.id)
          .returningAll()
          .executeTakeFirstOrThrow()
        return SandboxModel.parse(updated)
      }

      const row = SandboxModel.parse({
        id: input.id ?? randomUUID(),
        organizationId: orgId,
        userId: input.userId,
        providerKind: input.providerKind,
        externalId: input.externalId,
        instanceName: input.instanceName,
        status: input.status,
        sshHost: input.sshHost,
        sshPort: input.sshPort ?? 22,
        sshUser: input.sshUser ?? 'openbase',
        hostPublicKey: input.hostPublicKey,
        miseConfigSha256: input.miseConfigSha256 ?? null,
        lastActiveAt: input.lastActiveAt ?? now,
        createdAt: now,
        updatedAt: now,
      })
      await db.insertInto('sandboxes').values(row).execute()
      return row
    },

    async updateSandboxStatus(sandboxId: string, status: SandboxStatus): Promise<Sandbox | null> {
      assertCloudDialect()
      const now = new Date().toISOString()
      const updated = await db
        .updateTable('sandboxes')
        .set({ status, lastActiveAt: now, updatedAt: now })
        .where('id', '=', sandboxId)
        .returningAll()
        .executeTakeFirst()
      return updated ? SandboxModel.parse(updated) : null
    },

    async createSandboxSession(input: CreateSandboxSessionInput): Promise<SandboxSession> {
      assertCloudDialect()
      const orgId = validateOrganizationId(input.organizationId)
      const row = SandboxSessionModel.parse({
        id: randomUUID(),
        sandboxId: input.sandboxId,
        organizationId: orgId,
        workspaceId: input.workspaceId,
        userId: input.userId,
        muxBackend: input.muxBackend,
        muxSessionName: input.muxSessionName,
        flowRunId: input.flowRunId ?? null,
        status: 'active',
        createdAt: new Date().toISOString(),
        endedAt: null,
      })
      await db.insertInto('sandbox_sessions').values(row).execute()
      return row
    },

    async listSandboxSessions(sandboxId: string): Promise<SandboxSession[]> {
      assertCloudDialect()
      const rows = await db
        .selectFrom('sandbox_sessions')
        .selectAll()
        .where('sandboxId', '=', sandboxId)
        .orderBy('createdAt', 'desc')
        .execute()
      return rows.map((row) => SandboxSessionModel.parse(row))
    },

    async endSandboxSession(sessionId: string): Promise<SandboxSession | null> {
      assertCloudDialect()
      const updated = await db
        .updateTable('sandbox_sessions')
        .set({ status: 'ended', endedAt: new Date().toISOString() })
        .where('id', '=', sessionId)
        .returningAll()
        .executeTakeFirst()
      return updated ? SandboxSessionModel.parse(updated) : null
    },

    async setUserPreferredMuxBackend(userId: string, muxBackend: MuxBackend): Promise<void> {
      assertCloudDialect()
      const parsed = muxBackendSchema.parse(muxBackend)
      await db
        .updateTable('users')
        .set({ preferredMuxBackend: parsed })
        .where('id', '=', userId)
        .execute()
    },
  }
}

// Helpers ---------------------------------------------------------------------
function hashWorkstationConfig(miseToml: string, fnoxToml: string | null): string {
  return createHash('sha256')
    .update(miseToml)
    .update('\0')
    .update(fnoxToml ?? '')
    .digest('hex')
}
