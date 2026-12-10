import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { DifflabDb, WorkspaceValidationError, type DatabaseConfig } from 'difflab-db'
import type { AuthenticatedSession } from '../auth/index.js'
import {
  SandboxProviderUnavailableError,
  SshPoolSandboxProvider,
  type SandboxProvider,
} from './providers.js'
import { SandboxForbiddenError, SandboxService } from './service.js'
import { generateEd25519Keypair } from './ssh-ca.js'
import { decryptVaultSecret } from './vault.js'

// Setup -----------------------------------------------------------------------
let db: DifflabDb
let pglite: PGlite
let server: PGLiteSocketServer
let memberSession: AuthenticatedSession
let regularMemberSession: AuthenticatedSession
let outsiderSession: AuthenticatedSession
let caPrivateKeyPem = ''
let clientPubKey = ''
let orgId = ''

beforeAll(async () => {
  pglite = new PGlite()
  await pglite.waitReady
  server = new PGLiteSocketServer({ db: pglite, port: 0, host: '127.0.0.1', maxConnections: 15 })
  await server.start()
  const config: DatabaseConfig = {
    dialect: 'postgres',
    connectionString: `postgres://postgres@${server.getServerConn()}/postgres`,
  }
  await DifflabDb.migrate(config)
  db = await DifflabDb.fromConfig(config)

  const alice = await db.users.createUser({
    id: 'user-alice',
    email: 'alice@example.com',
    displayName: 'Alice',
  })
  const bob = await db.users.createUser({
    id: 'user-bob',
    email: 'bob@example.com',
    displayName: 'Bob',
  })
  const carol = await db.users.createUser({
    id: 'user-carol',
    email: 'carol@example.com',
    displayName: 'Carol',
  })
  const created = await db.organizations.createOrganization({
    slug: 'acme-sandboxes',
    name: 'Acme Sandboxes',
    ownerUserId: alice.id,
  })
  orgId = created.organization.id
  await db.organizations.upsertMember({
    organizationId: orgId,
    userId: carol.id,
    role: 'member',
  })
  await db.workspaces.createWorkspace('DIFFLAB', 'Difflab', [], {
    organizationId: orgId,
    userId: alice.id,
  })

  memberSession = {
    userId: alice.id,
    email: alice.email,
    name: alice.displayName,
    organizationId: orgId,
    via: 'bearer',
  }
  regularMemberSession = {
    userId: carol.id,
    email: carol.email,
    name: carol.displayName,
    organizationId: orgId,
    via: 'bearer',
  }
  outsiderSession = {
    userId: bob.id,
    email: bob.email,
    name: bob.displayName,
    organizationId: 'other-org',
    via: 'bearer',
  }

  const ca = await generateEd25519Keypair('test-ca')
  const client = await generateEd25519Keypair('test-client')
  caPrivateKeyPem = ca.privateKey
  clientPubKey = client.publicKey
})

// Tests -----------------------------------------------------------------------
describe('given SandboxService on PostgreSQL', () => {
  it('when a non-member acquires a sandbox, then it throws SandboxForbiddenError without calling the provider', async () => {
    // Arrange
    let providerCalled = false
    const spyProvider: SandboxProvider = {
      kind: 'webhook',
      async acquire() {
        providerCalled = true
        throw new Error('should not be called')
      },
      async status() {
        return 'ready'
      },
      async release() {},
    }
    const service = new SandboxService({
      db,
      provider: spyProvider,
      sshCaPrivateKeyPem: caPrivateKeyPem,
    })

    // Act & Assert
    await expect(
      service.acquire(outsiderSession, {
        orgSlug: 'acme-sandboxes',
        workspaceKey: 'DIFFLAB',
        clientPublicKey: clientPubKey,
      }),
    ).rejects.toThrow(SandboxForbiddenError)
    expect(providerCalled).toBe(false)
  })

  it('when clientPublicKey is invalid, then it rejects with WorkspaceValidationError without signing a cert', async () => {
    // Arrange
    const provider = new SshPoolSandboxProvider({
      hosts: ['box-1.tailnet.ts.net'],
      hostPublicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHostKey',
    })
    const service = new SandboxService({ db, provider, sshCaPrivateKeyPem: caPrivateKeyPem })

    // Act & Assert
    await expect(
      service.acquire(memberSession, {
        orgSlug: 'acme-sandboxes',
        workspaceKey: 'DIFFLAB',
        clientPublicKey: 'not-a-valid-key',
      }),
    ).rejects.toThrow(WorkspaceValidationError)
  })

  describe('given a ready ssh-pool provider', () => {
    it('when acquired with mux=herdr and mux=tmux, then it signs a short-lived OpenSSH cert, pins hostPublicKey, and records active sessions', async () => {
      // Arrange
      const provider = new SshPoolSandboxProvider({
        hosts: ['box-1.tailnet.ts.net'],
        hostPublicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHostKey',
      })
      const service = new SandboxService({ db, provider, sshCaPrivateKeyPem: caPrivateKeyPem })
      await service.upsertWorkstationConfig(memberSession, 'acme-sandboxes', {
        miseToml: '[tools]\nagy = "latest"\n',
        fnoxToml: '[secrets]\nOPENROUTER_API_KEY = { provider = "gcp-sm" }\n',
      })

      // Act
      const herdrHandle = await service.acquire(memberSession, {
        orgSlug: 'acme-sandboxes',
        workspaceKey: 'DIFFLAB',
        clientPublicKey: clientPubKey,
        muxBackend: 'herdr',
        flowRunId: '261207-tic-tac-toe',
      })
      const tmuxHandle = await service.acquire(memberSession, {
        orgSlug: 'acme-sandboxes',
        workspaceKey: 'DIFFLAB',
        clientPublicKey: clientPubKey,
        muxBackend: 'tmux',
        flowRunId: '261207-tic-tac-toe-tmux',
      })

      // Assert
      expect(herdrHandle.sandboxId).toBe(tmuxHandle.sandboxId)
      expect(herdrHandle.needsBootstrap).toBe(true)
      expect(tmuxHandle.needsBootstrap).toBe(false)
      expect(herdrHandle.transport.signedUserCert).toStartWith('ssh-ed25519-cert-v01@openssh.com ')
      expect(herdrHandle.transport.hostPublicKey).toBe(
        'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHostKey',
      )
      expect(herdrHandle.mux.backend).toBe('herdr')
      expect(herdrHandle.mux.attachCommand).toContain('herdr attach --session')
      expect(tmuxHandle.mux.backend).toBe('tmux')
      expect(tmuxHandle.mux.attachCommand).toContain('tmux new-session -A -s')

      const sessions = await db.sandboxes.listSandboxSessions(herdrHandle.sandboxId)
      expect(sessions.length).toBeGreaterThanOrEqual(2)
    })

    it('when the provider fails during acquire, then it throws SandboxProviderUnavailableError without recording an active session', async () => {
      // Arrange
      const failingProvider: SandboxProvider = {
        kind: 'webhook',
        async acquire() {
          throw new SandboxProviderUnavailableError('Cloud Run runner unavailable')
        },
        async status() {
          return 'missing'
        },
        async release() {},
      }
      const service = new SandboxService({
        db,
        provider: failingProvider,
        sshCaPrivateKeyPem: caPrivateKeyPem,
      })
      const existing = await db.sandboxes.findUserSandbox(orgId, memberSession.userId!)
      const beforeCount = existing
        ? (await db.sandboxes.listSandboxSessions(existing.id)).length
        : 0

      // Act & Assert
      await expect(
        service.acquire(memberSession, {
          orgSlug: 'acme-sandboxes',
          workspaceKey: 'DIFFLAB',
          clientPublicKey: clientPubKey,
        }),
      ).rejects.toThrow(SandboxProviderUnavailableError)
      const afterCount = existing ? (await db.sandboxes.listSandboxSessions(existing.id)).length : 0
      expect(afterCount).toBe(beforeCount)
    })

    it('when org mise.toml changes after a previous acquire, then the next acquire flags needsBootstrap and updates miseConfigSha256', async () => {
      // Arrange
      const provider = new SshPoolSandboxProvider({
        hosts: ['box-1.tailnet.ts.net'],
        hostPublicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHostKey',
      })
      const service = new SandboxService({ db, provider, sshCaPrivateKeyPem: caPrivateKeyPem })
      const updatedConfig = await service.upsertWorkstationConfig(memberSession, 'acme-sandboxes', {
        miseToml: '[tools]\nagy = "latest"\nbun = "1.4.2"\n',
      })

      // Act
      const reacquired = await service.acquire(memberSession, {
        orgSlug: 'acme-sandboxes',
        workspaceKey: 'DIFFLAB',
        clientPublicKey: clientPubKey,
      })
      const sandbox = await db.sandboxes.findUserSandbox(orgId, memberSession.userId!)

      // Assert
      expect(reacquired.needsBootstrap).toBe(true)
      expect(sandbox?.miseConfigSha256).toBe(updatedConfig.sha256)
    })
  })

  it('when storing an org vault secret (OPENROUTER_API_KEY), then it encrypts at rest, never returns plaintext on list, and deletes cleanly', async () => {
    // Arrange
    const encryptionKey = 'test-kms-master-key-32bytes-min'
    const service = new SandboxService({ db, encryptionKey })

    // Act
    const saved = await service.upsertVaultSecret(memberSession, 'acme-sandboxes', {
      key: 'OPENROUTER_API_KEY',
      value: 'sk-or-v1-super-secret-value',
      kmsKeyRef: 'projects/test/locations/global/keyRings/difflab/cryptoKeys/vault',
    })
    const listed = await service.listVaultSecrets(memberSession, 'acme-sandboxes')
    const rawRow = await db.sandboxes.getVaultSecretCiphertext(orgId, 'OPENROUTER_API_KEY')
    const deleted = await service.deleteVaultSecret(
      memberSession,
      'acme-sandboxes',
      'OPENROUTER_API_KEY',
    )

    // Assert
    expect(saved.key).toBe('OPENROUTER_API_KEY')
    expect(listed).toHaveLength(1)
    expect(JSON.stringify(listed)).not.toContain('sk-or-v1-super-secret-value')
    expect(rawRow?.ciphertext).toStartWith('v1:aes256gcm:')
    expect(decryptVaultSecret(rawRow!.ciphertext, encryptionKey)).toBe(
      'sk-or-v1-super-secret-value',
    )
    expect(deleted.deleted).toBe(true)
  })

  it('when a regular org member tries to mutate workstation config, vault, or release another user sandbox, then it throws SandboxForbiddenError while the owner can list and end sessions', async () => {
    // Arrange
    const provider = new SshPoolSandboxProvider({
      hosts: ['box-1.tailnet.ts.net'],
      hostPublicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHostKey',
    })
    const service = new SandboxService({
      db,
      provider,
      sshCaPrivateKeyPem: caPrivateKeyPem,
      encryptionKey: 'test-kms-master-key-32bytes-min',
    })
    const aliceSandbox = await db.sandboxes.findUserSandbox(orgId, memberSession.userId!)
    expect(aliceSandbox).not.toBeNull()

    // Act & Assert: non-admin org member is forbidden
    await expect(
      service.upsertWorkstationConfig(regularMemberSession, 'acme-sandboxes', {
        miseToml: '[tools]\nnode = "22"\n',
      }),
    ).rejects.toThrow(SandboxForbiddenError)
    await expect(
      service.upsertVaultSecret(regularMemberSession, 'acme-sandboxes', {
        key: 'ANTHROPIC_API_KEY',
        value: 'sk-ant-test',
      }),
    ).rejects.toThrow(SandboxForbiddenError)
    await expect(service.release(regularMemberSession, aliceSandbox!.id)).rejects.toThrow(
      SandboxForbiddenError,
    )

    // Act & Assert: owner can list and end active sessions
    const sessions = await service.listSessions(memberSession, aliceSandbox!.id)
    expect(sessions.length).toBeGreaterThanOrEqual(1)
    const ended = await service.endSession(memberSession, aliceSandbox!.id, sessions[0]!.id)
    expect(ended.status).toBe('ended')
    expect(ended.endedAt).not.toBeNull()
  })
})

// Cleanup ---------------------------------------------------------------------
afterAll(async () => {
  await db?.close()
  await server?.stop()
  await pglite?.close()
})
