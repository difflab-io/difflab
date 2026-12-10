import {
  OrganizationNotFoundError,
  WorkspaceNotFoundError,
  WorkspaceValidationError,
  type DifflabDb,
  type MuxBackend,
  type OrgVaultSecret,
  type Sandbox,
  type SandboxSession,
  type WorkstationConfig,
} from 'difflab-db'
import { createAppLogger, type ILogLayer } from 'utils/logx'
import type { AuthenticatedSession } from '../auth/index.js'
import { getWebRuntime } from '../runtime.js'
import {
  createSandboxProviderFromEnv,
  SandboxProviderUnavailableError,
  type SandboxProvider,
} from './providers.js'
import { isValidEd25519PublicKey, signOpenSshUserCertificate } from './ssh-ca.js'
import { encryptVaultSecret } from './vault.js'
import {
  buildMuxAttachCommand,
  buildSandboxInstanceName,
  mergeWorkstationMiseToml,
  sanitizeMuxSessionName,
} from './workstation.js'

// Types -----------------------------------------------------------------------
/** Request payload for `POST /api/sandboxes/acquire`. */
export type SandboxAcquireRequest = {
  readonly orgSlug: string
  readonly workspaceKey: string
  readonly clientPublicKey: string
  readonly muxBackend?: MuxBackend
  readonly flowRunId?: string
}

/** Connection handle returned by `POST /api/sandboxes/acquire`. */
export type SandboxHandle = {
  readonly sandboxId: string
  readonly sessionId: string
  readonly instanceName: string
  readonly transport: {
    readonly kind: 'ssh'
    readonly host: string
    readonly port: number
    readonly user: string
    readonly hostPublicKey: string
    readonly signedUserCert: string
    readonly proxyCommand?: string
  }
  readonly mux: {
    readonly backend: MuxBackend
    readonly session: string
    readonly attachCommand: string
  }
  readonly status: 'ready' | 'bootstrapping'
  readonly needsBootstrap: boolean
}

/** Injectable options for `SandboxService`. */
export type SandboxServiceOptions = {
  readonly db?: DifflabDb
  readonly provider?: SandboxProvider | null
  readonly sshCaPrivateKeyPem?: string
  readonly encryptionKey?: string
  readonly certTtlMinutes?: number
  readonly logger?: ILogLayer
}

/** Error thrown when a caller is not authorized to access an organization's sandbox. */
export class SandboxForbiddenError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SandboxForbiddenError'
  }
}

// API -------------------------------------------------------------------------
/** Domain service coordinating org workstation configs, `SandboxProvider`, and SSH User CA signing. */
export class SandboxService {
  private readonly injectedDb?: DifflabDb
  private readonly injectedProvider?: SandboxProvider | null
  private readonly sshCaPrivateKeyPem?: string
  private readonly encryptionKey?: string
  private readonly certTtlMinutes: number
  private readonly logger: ILogLayer

  constructor(options: SandboxServiceOptions = {}) {
    this.injectedDb = options.db
    this.injectedProvider = options.provider
    this.sshCaPrivateKeyPem = options.sshCaPrivateKeyPem
    this.encryptionKey = options.encryptionKey
    this.certTtlMinutes = options.certTtlMinutes ?? 30
    this.logger = options.logger ?? createAppLogger(['web', 'api', 'sandboxes'])
  }

  async getOrgSandboxSummary(
    session: AuthenticatedSession,
    orgSlug: string,
  ): Promise<{
    organizationId: string
    organizationSlug: string
    workstation: WorkstationConfig | null
    sandbox: Sandbox | null
    vaultSecrets: Array<
      Pick<OrgVaultSecret, 'id' | 'key' | 'kmsKeyRef' | 'updatedByUserId' | 'updatedAt'>
    >
  }> {
    const db = await this.getDb()
    const org = await this.requireOrgMembership(db, session, orgSlug)
    const [workstation, sandbox, vaultSecrets] = await Promise.all([
      db.sandboxes.getWorkstationConfig(org.id),
      db.sandboxes.findOrgSandbox(org.id),
      db.sandboxes.listVaultSecrets(org.id),
    ])
    return {
      organizationId: org.id,
      organizationSlug: org.slug,
      workstation,
      sandbox,
      vaultSecrets,
    }
  }

  async listVaultSecrets(
    session: AuthenticatedSession,
    orgSlug: string,
  ): Promise<
    Array<Pick<OrgVaultSecret, 'id' | 'key' | 'kmsKeyRef' | 'updatedByUserId' | 'updatedAt'>>
  > {
    const db = await this.getDb()
    const org = await this.requireOrgAdmin(db, session, orgSlug)
    return await db.sandboxes.listVaultSecrets(org.id)
  }

  async upsertVaultSecret(
    session: AuthenticatedSession,
    orgSlug: string,
    input: { key: string; value: string; kmsKeyRef?: string | null },
  ): Promise<Pick<OrgVaultSecret, 'id' | 'key' | 'kmsKeyRef' | 'updatedByUserId' | 'updatedAt'>> {
    const db = await this.getDb()
    const org = await this.requireOrgAdmin(db, session, orgSlug)
    const keyName = input.key.trim().toUpperCase()
    if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(keyName)) {
      throw new WorkspaceValidationError('Secret key must be UPPER_SNAKE_CASE (2-64 chars)')
    }
    if (!input.value) {
      throw new WorkspaceValidationError('Secret value must be nonempty')
    }
    const masterKey =
      this.encryptionKey ?? process.env.DIFFLAB_ENCRYPTION_KEY ?? process.env.SESSION_SECRET ?? ''
    if (!masterKey.trim()) {
      throw new SandboxProviderUnavailableError(
        'DIFFLAB_ENCRYPTION_KEY or SESSION_SECRET must be configured to store vault secrets',
      )
    }
    const ciphertext = encryptVaultSecret(input.value, masterKey)
    return await db.sandboxes.upsertVaultSecret({
      organizationId: org.id,
      key: keyName,
      ciphertext,
      kmsKeyRef: input.kmsKeyRef ?? null,
      updatedByUserId: session.userId,
    })
  }

  async deleteVaultSecret(
    session: AuthenticatedSession,
    orgSlug: string,
    key: string,
  ): Promise<{ deleted: boolean }> {
    const db = await this.getDb()
    const org = await this.requireOrgAdmin(db, session, orgSlug)
    const deleted = await db.sandboxes.deleteVaultSecret(org.id, key)
    return { deleted }
  }

  async getWorkstationConfig(
    session: AuthenticatedSession,
    orgSlug: string,
  ): Promise<WorkstationConfig | null> {
    const db = await this.getDb()
    const org = await this.requireOrgMembership(db, session, orgSlug)
    return await db.sandboxes.getWorkstationConfig(org.id)
  }

  async upsertWorkstationConfig(
    session: AuthenticatedSession,
    orgSlug: string,
    input: { miseToml: string; fnoxToml?: string | null },
  ): Promise<WorkstationConfig> {
    const db = await this.getDb()
    const org = await this.requireOrgAdmin(db, session, orgSlug)
    return await db.sandboxes.upsertWorkstationConfig({
      organizationId: org.id,
      miseToml: input.miseToml,
      fnoxToml: input.fnoxToml ?? null,
      updatedByUserId: session.userId,
    })
  }

  async acquire(session: AuthenticatedSession, req: SandboxAcquireRequest): Promise<SandboxHandle> {
    if (!session.userId) {
      throw new SandboxForbiddenError(
        'Authenticated user identity is required to acquire a sandbox',
      )
    }
    if (!isValidEd25519PublicKey(req.clientPublicKey)) {
      throw new WorkspaceValidationError('clientPublicKey must be a valid ssh-ed25519 public key')
    }

    const db = await this.getDb()
    const org = await this.requireOrgMembership(db, session, req.orgSlug)
    const workspaces = await db.workspaces.listWorkspaces({
      organizationId: org.id,
      userId: session.userId,
    })
    const workspace = workspaces.find(
      (ws) => ws.key.toUpperCase() === req.workspaceKey.trim().toUpperCase(),
    )
    if (!workspace) {
      throw new WorkspaceNotFoundError(`Workspace not found: ${req.workspaceKey}`)
    }

    const provider = this.resolveProvider()
    const caKey = this.sshCaPrivateKeyPem ?? process.env.DIFFLAB_SANDBOX_SSH_CA_PRIVATE_KEY ?? ''
    if (!caKey.trim()) {
      throw new SandboxProviderUnavailableError(
        'DIFFLAB_SANDBOX_SSH_CA_PRIVATE_KEY is not configured',
      )
    }

    const user = await db.users.getUserById(session.userId)
    const muxBackend: MuxBackend = req.muxBackend ?? user?.preferredMuxBackend ?? 'herdr'
    const workstation = await db.sandboxes.getWorkstationConfig(org.id)
    const existingSandbox = await db.sandboxes.findUserSandbox(org.id, session.userId)
    const targetMiseSha = workstation?.sha256 ?? null
    const needsBootstrap =
      targetMiseSha !== null && existingSandbox?.miseConfigSha256 !== targetMiseSha
    const instanceName = buildSandboxInstanceName(org.slug, session.userId)
    const mergedMiseToml = mergeWorkstationMiseToml(workstation?.miseToml ?? '', instanceName)
    const muxSession = sanitizeMuxSessionName(
      req.flowRunId ? `flow-${req.flowRunId}` : `ws-${workspace.key}`,
    )

    const acquired = await provider.acquire({
      orgId: org.id,
      orgSlug: org.slug,
      workspaceKey: workspace.key,
      userId: session.userId,
      instanceName,
      mergedMiseToml,
      fnoxToml: workstation?.fnoxToml ?? null,
      muxBackend,
      muxSession,
      flowRunId: req.flowRunId,
      needsBootstrap,
    })

    const signedUserCert = await signOpenSshUserCertificate({
      caPrivateKeyPem: caKey,
      clientPublicKey: req.clientPublicKey,
      principal: acquired.sshUser,
      keyId: `${org.slug}/${session.userId}/${acquired.instanceName}`,
      ttlMinutes: this.certTtlMinutes,
    })

    const sandbox = await db.sandboxes.upsertSandbox({
      organizationId: org.id,
      userId: session.userId,
      providerKind: provider.kind,
      externalId: acquired.externalId,
      instanceName: acquired.instanceName,
      status: acquired.status,
      sshHost: acquired.sshHost,
      sshPort: acquired.sshPort,
      sshUser: acquired.sshUser,
      hostPublicKey: acquired.hostPublicKey,
      miseConfigSha256: workstation?.sha256 ?? null,
    })

    const sandboxSession = await db.sandboxes.createSandboxSession({
      sandboxId: sandbox.id,
      organizationId: org.id,
      workspaceId: workspace.id,
      userId: session.userId,
      muxBackend,
      muxSessionName: muxSession,
      flowRunId: req.flowRunId ?? null,
    })

    this.logger
      .withMetadata({
        organization_slug: org.slug,
        sandbox_id: sandbox.id,
        session_id: sandboxSession.id,
        mux_backend: muxBackend,
        provider: provider.kind,
      })
      .info('Acquired sandbox session')

    return {
      sandboxId: sandbox.id,
      sessionId: sandboxSession.id,
      instanceName: sandbox.instanceName,
      transport: {
        kind: 'ssh',
        host: acquired.sshHost,
        port: acquired.sshPort,
        user: acquired.sshUser,
        hostPublicKey: acquired.hostPublicKey,
        signedUserCert,
        proxyCommand: acquired.proxyCommand,
      },
      mux: {
        backend: muxBackend,
        session: muxSession,
        attachCommand: buildMuxAttachCommand(muxBackend, muxSession),
      },
      status: acquired.status,
      needsBootstrap,
    }
  }

  async getStatus(
    session: AuthenticatedSession,
    sandboxId: string,
  ): Promise<{ sandboxId: string; status: string; instanceName: string }> {
    const db = await this.getDb()
    const sandbox = await db.sandboxes.getSandboxById(sandboxId)
    if (!sandbox) {
      throw new WorkspaceNotFoundError(`Sandbox not found: ${sandboxId}`)
    }
    await this.requireSandboxOwnerOrAdmin(db, session, sandbox)
    const provider = this.resolveProvider()
    const liveStatus = await provider.status(sandbox.externalId)
    const mappedStatus = liveStatus === 'missing' ? 'terminated' : liveStatus
    if (mappedStatus !== sandbox.status) {
      await db.sandboxes.updateSandboxStatus(sandbox.id, mappedStatus)
    }
    return { sandboxId: sandbox.id, status: mappedStatus, instanceName: sandbox.instanceName }
  }

  async release(session: AuthenticatedSession, sandboxId: string): Promise<{ ok: true }> {
    const db = await this.getDb()
    const sandbox = await db.sandboxes.getSandboxById(sandboxId)
    if (!sandbox) {
      throw new WorkspaceNotFoundError(`Sandbox not found: ${sandboxId}`)
    }
    await this.requireSandboxOwnerOrAdmin(db, session, sandbox)
    const provider = this.resolveProvider()
    await provider.release(sandbox.externalId)
    await db.sandboxes.updateSandboxStatus(sandbox.id, 'stopped')
    return { ok: true }
  }

  async listSessions(session: AuthenticatedSession, sandboxId: string): Promise<SandboxSession[]> {
    const db = await this.getDb()
    const sandbox = await db.sandboxes.getSandboxById(sandboxId)
    if (!sandbox) {
      throw new WorkspaceNotFoundError(`Sandbox not found: ${sandboxId}`)
    }
    await this.requireSandboxOwnerOrAdmin(db, session, sandbox)
    return await db.sandboxes.listSandboxSessions(sandbox.id)
  }

  async endSession(
    session: AuthenticatedSession,
    sandboxId: string,
    sessionId: string,
  ): Promise<SandboxSession> {
    const db = await this.getDb()
    const sandbox = await db.sandboxes.getSandboxById(sandboxId)
    if (!sandbox) {
      throw new WorkspaceNotFoundError(`Sandbox not found: ${sandboxId}`)
    }
    await this.requireSandboxOwnerOrAdmin(db, session, sandbox)
    const ended = await db.sandboxes.endSandboxSession(sessionId)
    if (!ended || ended.sandboxId !== sandbox.id) {
      throw new WorkspaceNotFoundError(`Sandbox session not found: ${sessionId}`)
    }
    return ended
  }

  // Helpers -------------------------------------------------------------------
  private async getDb(): Promise<DifflabDb> {
    return this.injectedDb ?? (await getWebRuntime().getDb())
  }

  private resolveProvider(): SandboxProvider {
    const provider =
      this.injectedProvider !== undefined ? this.injectedProvider : createSandboxProviderFromEnv()
    if (!provider) {
      throw new SandboxProviderUnavailableError('No DIFFLAB_SANDBOX_PROVIDER is configured')
    }
    return provider
  }

  private async requireOrgMembership(
    db: DifflabDb,
    session: AuthenticatedSession,
    orgSlug: string,
  ) {
    const org = await db.organizations.getOrganizationBySlug(orgSlug)
    if (!org) {
      throw new OrganizationNotFoundError(`Organization not found: ${orgSlug}`)
    }
    await this.requireOrgMembershipById(db, session, org.id)
    return org
  }

  private async requireOrgMembershipById(
    db: DifflabDb,
    session: AuthenticatedSession,
    organizationId: string,
  ): Promise<void> {
    if (!session.userId) {
      throw new SandboxForbiddenError('Authenticated user is required')
    }
    const orgs = await db.organizations.listOrganizationsForUser(session.userId)
    if (!orgs.some((org) => org.id === organizationId)) {
      throw new SandboxForbiddenError('Caller is not a member of the target organization')
    }
  }

  private async requireOrgAdmin(db: DifflabDb, session: AuthenticatedSession, orgSlug: string) {
    const org = await this.requireOrgMembership(db, session, orgSlug)
    const role = await db.organizations.getMemberRole(org.id, session.userId!)
    if (role !== 'owner' && role !== 'admin') {
      throw new SandboxForbiddenError('Organization owner or admin role is required')
    }
    return org
  }

  private async requireSandboxOwnerOrAdmin(
    db: DifflabDb,
    session: AuthenticatedSession,
    sandbox: Sandbox,
  ): Promise<void> {
    await this.requireOrgMembershipById(db, session, sandbox.organizationId)
    if (sandbox.userId && sandbox.userId === session.userId) {
      return
    }
    const role = await db.organizations.getMemberRole(sandbox.organizationId, session.userId!)
    if (role !== 'owner' && role !== 'admin') {
      throw new SandboxForbiddenError('Sandbox owner or organization admin role is required')
    }
  }
}
